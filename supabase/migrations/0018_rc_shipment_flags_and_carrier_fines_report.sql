-- ПУЛЬС: признаки специальных рейсов и корректная связка legacy-штрафов перевозчиков.
-- Применять после 0017_rc_shipment_schedule_dispatcher_access.sql.
begin;

-- 1) Признаки рейса РЦ.
alter table public.rc_shipments
  add column if not exists is_refrigerated boolean not null default false,
  add column if not exists is_not_redeemed boolean not null default false;

do $$ begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.rc_shipments'::regclass
      and conname = 'rc_shipments_refrigerated_only_extra_chk'
  ) then
    alter table public.rc_shipments
      add constraint rc_shipments_refrigerated_only_extra_chk
      check (not is_refrigerated or is_extra);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.rc_shipments'::regclass
      and conname = 'rc_shipments_not_redeemed_only_planned_chk'
  ) then
    alter table public.rc_shipments
      add constraint rc_shipments_not_redeemed_only_planned_chk
      check (not is_not_redeemed or not is_extra);
  end if;
end $$;

-- Dispatcher may mark a scheduled plan row as not redeemed. This is a dispatcher
-- field; the refrigerated flag is only supplied when creating an extra trip.
create or replace function public.guard_rc_shipment_write()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_all boolean := public.rc_shipment_can_manage_all();
  v_dispatcher boolean := public.rc_shipment_can_edit_dispatcher_fields();
  v_shift boolean := public.rc_shipment_can_edit_shift_fields();
begin
  if tg_op = 'INSERT' then
    if not public.rc_shipment_can_create() then
      raise exception 'Недостаточно прав для добавления рейса отгрузки.' using errcode = '42501';
    end if;
    if not v_all then
      if new.loading_start is not null or new.loading_end is not null or new.departure_time is not null
        or new.loader_id is not null or new.kdkz is not null or new.im_stock is not null
        or new.kdk is not null or new.auto_fill_move is not null then
        raise exception 'Диспетчер не может заполнять поля старшего смены.' using errcode = '42501';
      end if;
      if new.is_extra then
        if new.schedule_id is not null or new.scheduled_sequence is not null then
          raise exception 'Дополнительный рейс не может менять базовый график.' using errcode = '42501';
        end if;
      else
        if new.schedule_id is null or new.scheduled_sequence is null or not exists (
          select 1 from public.rc_shipment_schedules s
          where s.id = new.schedule_id
            and s.business_unit_id = new.business_unit_id
            and s.weekday = extract(isodow from new.shipment_date)::integer
            and s.is_active = true
            and new.scheduled_sequence between 1 and s.machine_count
        ) then
          raise exception 'Плановый рейс должен быть создан по действующему графику БЕ.' using errcode = '42501';
        end if;
      end if;
    end if;
    new.created_by := auth.uid();
    new.created_at := now();
    new.updated_by := auth.uid();
    new.updated_at := now();
    return new;
  end if;

  if not public.rc_shipment_can_access() then
    raise exception 'Нет доступа к модулю отгрузки.' using errcode = '42501';
  end if;

  if v_all then
    new.updated_by := auth.uid();
    new.updated_at := now();
    return new;
  end if;

  if v_dispatcher then
    if (to_jsonb(new) - array['business_unit_id','plan_time','trip_number','arrival_time','gate','vehicle_number','phone','is_not_redeemed','updated_by','updated_at','total_kdkz_stock','total_quantity'])
       is distinct from
       (to_jsonb(old) - array['business_unit_id','plan_time','trip_number','arrival_time','gate','vehicle_number','phone','is_not_redeemed','updated_by','updated_at','total_kdkz_stock','total_quantity']) then
      raise exception 'Диспетчеру доступны только поля A, B, C, D, E, K, L и отметка «Не выкуплен».' using errcode = '42501';
    end if;
  elsif v_shift then
    if (to_jsonb(new) - array['loading_start','loading_end','departure_time','loader_id','kdkz','im_stock','kdk','auto_fill_move','updated_by','updated_at','total_kdkz_stock','total_quantity'])
       is distinct from
       (to_jsonb(old) - array['loading_start','loading_end','departure_time','loader_id','kdkz','im_stock','kdk','auto_fill_move','updated_by','updated_at','total_kdkz_stock','total_quantity']) then
      raise exception 'Старшему смены доступны только поля F, G, H, J, M, N, P и Q.' using errcode = '42501';
    end if;
  else
    raise exception 'Роль доступна только для просмотра.' using errcode = '42501';
  end if;

  new.updated_by := auth.uid();
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function public.guard_rc_shipment_write() from public;

-- 2) Подтягиваем старые штрафы к справочнику по названию перевозчика.
-- Отчёт на фронте дополнительно учитывает legacy-записи, где carrier_id остался NULL.
update public.transport_issue_events e
set carrier_id = c.id
from public.transport_carriers c
where e.carrier_id is null
  and nullif(btrim(e.carrier), '') is not null
  and lower(regexp_replace(btrim(e.carrier), '\s+', ' ', 'g'))
      = lower(regexp_replace(btrim(c.name), '\s+', ' ', 'g'));

create index if not exists transport_issue_events_carrier_fine_report_idx
  on public.transport_issue_events (event_date, carrier_id)
  where flag_20_percent = true and responsible_party = 'Перевозчик';

commit;
