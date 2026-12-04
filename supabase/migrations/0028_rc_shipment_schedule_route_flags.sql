-- 0028: refrigeration flags and double-route configuration in RC weekly schedules.
-- Apply after 0027_rc_vehicle_driver_lookup.sql.

begin;

-- A refrigerated trip may be either scheduled or extra.
alter table public.rc_shipments
  drop constraint if exists rc_shipments_refrigerated_only_extra_chk;

-- The business_unit_id of a schedule is its final destination.
-- For a double route, intermediate_business_unit_id stores the intermediate stop.
alter table public.rc_shipment_schedules
  add column if not exists is_refrigerated boolean not null default false,
  add column if not exists is_double_trip boolean not null default false,
  add column if not exists intermediate_business_unit_id uuid references public.business_units(id) on delete restrict;

comment on column public.rc_shipment_schedules.business_unit_id is
  'Конечная БЕ рейса по графику; при сдвоенном маршруте промежуточная БЕ хранится отдельно.';
comment on column public.rc_shipment_schedules.intermediate_business_unit_id is
  'Промежуточная БЕ сдвоенного маршрута; рейс строится от этой БЕ к business_unit_id графика.';
comment on column public.rc_shipment_schedules.is_refrigerated is
  'Признак рефрижератора для всех рейсов данной строки графика.';

-- Validate both the final and intermediate points of a scheduled route.
create or replace function public.guard_rc_shipment_business_unit()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if tg_table_name = 'rc_shipment_schedules' then
    if not exists (
      select 1 from public.business_units bu
      where bu.id = new.business_unit_id and bu.kind = 'BE' and bu.is_active = true
    ) then
      raise exception 'В график можно добавить только активную конечную бизнес-единицу.' using errcode = '23514';
    end if;

    if coalesce(new.is_double_trip, false) then
      if new.intermediate_business_unit_id is null
        or new.intermediate_business_unit_id = new.business_unit_id then
        raise exception 'Для сдвоенного маршрута выберите другую промежуточную БЕ.' using errcode = '23514';
      end if;
      if not exists (
        select 1 from public.business_units bu
        where bu.id = new.intermediate_business_unit_id and bu.kind = 'BE' and bu.is_active = true
      ) then
        raise exception 'Промежуточная точка должна быть активной бизнес-единицей.' using errcode = '23514';
      end if;
    elsif new.intermediate_business_unit_id is not null then
      raise exception 'Для обычного маршрута промежуточная БЕ не указывается.' using errcode = '23514';
    end if;
  else
    if tg_op = 'INSERT' then
      if not exists (
        select 1 from public.business_units bu
        where bu.id = new.business_unit_id and bu.kind = 'BE' and bu.is_active = true
      ) then
        raise exception 'Для рейса выберите активную промежуточную бизнес-единицу.' using errcode = '23514';
      end if;
    elsif new.business_unit_id is distinct from old.business_unit_id then
      if not exists (
        select 1 from public.business_units bu
        where bu.id = new.business_unit_id and bu.kind = 'BE' and bu.is_active = true
      ) then
        raise exception 'Для рейса выберите активную промежуточную бизнес-единицу.' using errcode = '23514';
      end if;
    end if;

    if coalesce(new.is_double_trip, false) then
      if new.second_business_unit_id is null or new.second_business_unit_id = new.business_unit_id then
        raise exception 'Для сдвоенного рейса выберите две разные бизнес-единицы.' using errcode = '23514';
      end if;
      if not exists (
        select 1 from public.business_units bu
        where bu.id = new.second_business_unit_id and bu.kind = 'BE' and bu.is_active = true
      ) then
        raise exception 'Конечная бизнес-единица должна быть активной БЕ.' using errcode = '23514';
      end if;
    elsif new.second_business_unit_id is not null then
      raise exception 'Для обычного рейса конечная БЕ не указывается.' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_rc_shipment_business_unit() from public;

drop trigger if exists rc_shipment_schedules_guard_be on public.rc_shipment_schedules;
create trigger rc_shipment_schedules_guard_be
  before insert or update of business_unit_id, is_double_trip, intermediate_business_unit_id
  on public.rc_shipment_schedules
  for each row execute function public.guard_rc_shipment_business_unit();

-- Generate each scheduled shipment using the configured route and refrigeration flag.
create or replace function public.generate_rc_shipment_plan(p_shipment_date date)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_inserted integer := 0;
  v_weekday integer;
begin
  if p_shipment_date is null then raise exception 'Укажите дату отгрузки.' using errcode = '22004'; end if;
  if not public.rc_shipment_can_create() then raise exception 'Недостаточно прав для формирования плана отгрузки.' using errcode = '42501'; end if;
  v_weekday := extract(isodow from p_shipment_date)::integer;

  insert into public.rc_shipments(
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
    on intermediate_bu.id = s.intermediate_business_unit_id and intermediate_bu.kind = 'BE' and intermediate_bu.is_active = true
  where s.weekday = v_weekday and s.is_active = true and s.machine_count > 0
    and (not s.is_double_trip or (s.intermediate_business_unit_id is not null and intermediate_bu.id is not null))
  on conflict do nothing;
  get diagnostics v_inserted = row_count;
  return jsonb_build_object('inserted',v_inserted,'shipment_date',p_shipment_date,'weekday',v_weekday);
end;
$$;
revoke all on function public.generate_rc_shipment_plan(date) from public;
grant execute on function public.generate_rc_shipment_plan(date) to authenticated;

-- Both dispatcher and senior shift may edit the relocated loading/quantity fields.
-- Senior Shift remains restricted to those fields only.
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
        raise exception 'При создании рейса поля загрузки и объёмов заполняются после формирования карточки.' using errcode = '42501';
      end if;
      if new.is_extra then
        if new.schedule_id is not null or new.scheduled_sequence is not null then
          raise exception 'Дополнительный рейс не может менять базовый график.' using errcode = '42501';
        end if;
      else
        if new.schedule_id is null or new.scheduled_sequence is null or not exists (
          select 1 from public.rc_shipment_schedules s
          where s.id = new.schedule_id
            and s.business_unit_id = coalesce(new.second_business_unit_id, new.business_unit_id)
            and s.weekday = extract(isodow from new.shipment_date)::integer
            and s.is_active = true
            and new.scheduled_sequence between 1 and s.machine_count
            and s.is_double_trip = coalesce(new.is_double_trip, false)
            and s.intermediate_business_unit_id is not distinct from
              (case when coalesce(new.is_double_trip, false) then new.business_unit_id else null end)
            and s.is_refrigerated = coalesce(new.is_refrigerated, false)
        ) then
          raise exception 'Плановый рейс должен соответствовать действующему графику и маршруту БЕ.' using errcode = '42501';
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
    if (to_jsonb(new) - array[
      'business_unit_id','is_double_trip','second_business_unit_id','driver_name',
      'plan_time','trip_number','arrival_time','gate','vehicle_number','phone','is_not_redeemed','is_refrigerated',
      'loading_start','loading_end','departure_time','loader_id','kdkz','im_stock','kdk','auto_fill_move',
      'updated_by','updated_at','total_kdkz_stock','total_quantity'
    ]) is distinct from (to_jsonb(old) - array[
      'business_unit_id','is_double_trip','second_business_unit_id','driver_name',
      'plan_time','trip_number','arrival_time','gate','vehicle_number','phone','is_not_redeemed','is_refrigerated',
      'loading_start','loading_end','departure_time','loader_id','kdkz','im_stock','kdk','auto_fill_move',
      'updated_by','updated_at','total_kdkz_stock','total_quantity'
    ]) then
      raise exception 'Диспетчеру доступны данные маршрута, автомобиля, признаки рейса и поля отгрузки.' using errcode = '42501';
    end if;
  elsif v_shift then
    if (to_jsonb(new) - array[
      'loading_start','loading_end','departure_time','loader_id','kdkz','im_stock',
      'kdk','auto_fill_move','updated_by','updated_at','total_kdkz_stock','total_quantity'
    ]) is distinct from (to_jsonb(old) - array[
      'loading_start','loading_end','departure_time','loader_id','kdkz','im_stock',
      'kdk','auto_fill_move','updated_by','updated_at','total_kdkz_stock','total_quantity'
    ]) then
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

notify pgrst, 'reload schema';

commit;
