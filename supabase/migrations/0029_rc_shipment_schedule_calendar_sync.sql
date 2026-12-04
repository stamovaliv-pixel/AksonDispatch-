-- 0029: synchronize already generated future trips with the current weekly schedule.
-- Apply after 0028_rc_shipment_schedule_route_flags.sql.

begin;

create or replace function public.generate_rc_shipment_plan(p_shipment_date date)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_inserted integer := 0;
  v_updated integer := 0;
  v_weekday integer;
begin
  if p_shipment_date is null then
    raise exception 'Укажите дату отгрузки.' using errcode = '22004';
  end if;
  if not public.rc_shipment_can_create() then
    raise exception 'Недостаточно прав для формирования плана отгрузки.' using errcode = '42501';
  end if;

  v_weekday := extract(isodow from p_shipment_date)::integer;

  -- A scheduled machine is one shipment, even if it visits two business units.
  -- Re-running the planner now synchronizes route/time/flags for existing rows;
  -- operational data entered in the shipment card is deliberately preserved.
  with upserted as (
    insert into public.rc_shipments as current_shipment(
      shipment_date, business_unit_id, is_double_trip, second_business_unit_id,
      schedule_id, scheduled_sequence, is_extra, is_refrigerated, plan_time
    )
    select
      p_shipment_date,
      case when s.is_double_trip then s.intermediate_business_unit_id else s.business_unit_id end,
      s.is_double_trip,
      case when s.is_double_trip then s.business_unit_id else null end,
      s.id, seq.n, false, s.is_refrigerated, s.planned_time
    from public.rc_shipment_schedules s
    cross join lateral generate_series(1, s.machine_count) as seq(n)
    join public.business_units final_bu
      on final_bu.id = s.business_unit_id and final_bu.kind = 'BE' and final_bu.is_active = true
    left join public.business_units intermediate_bu
      on intermediate_bu.id = s.intermediate_business_unit_id
      and intermediate_bu.kind = 'BE' and intermediate_bu.is_active = true
    where s.weekday = v_weekday and s.is_active = true and s.machine_count > 0
      and (not s.is_double_trip or (s.intermediate_business_unit_id is not null and intermediate_bu.id is not null))
    on conflict (shipment_date, schedule_id, scheduled_sequence) where schedule_id is not null
    do update set
      business_unit_id = excluded.business_unit_id,
      is_double_trip = excluded.is_double_trip,
      second_business_unit_id = excluded.second_business_unit_id,
      is_refrigerated = excluded.is_refrigerated,
      plan_time = excluded.plan_time,
      updated_by = auth.uid(),
      updated_at = now()
    where (
      current_shipment.business_unit_id,
      current_shipment.is_double_trip,
      current_shipment.second_business_unit_id,
      current_shipment.is_refrigerated,
      current_shipment.plan_time
    ) is distinct from (
      excluded.business_unit_id,
      excluded.is_double_trip,
      excluded.second_business_unit_id,
      excluded.is_refrigerated,
      excluded.plan_time
    )
    returning (current_shipment.xmax = 0) as was_inserted
  )
  select
    count(*) filter (where was_inserted)::integer,
    count(*) filter (where not was_inserted)::integer
  into v_inserted, v_updated
  from upserted;

  return jsonb_build_object(
    'inserted', v_inserted,
    'updated', v_updated,
    'synchronized', v_inserted + v_updated,
    'shipment_date', p_shipment_date,
    'weekday', v_weekday
  );
end;
$$;

revoke all on function public.generate_rc_shipment_plan(date) from public;
grant execute on function public.generate_rc_shipment_plan(date) to authenticated;

notify pgrst, 'reload schema';

commit;
