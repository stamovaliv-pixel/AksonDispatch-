-- 0026: водитель, сдвоенный маршрут и права диспетчера на новые поля.
-- Применять после 0025_fuel_fp_annual_plan.sql.

alter table public.rc_shipments
  add column if not exists driver_name varchar(180),
  add column if not exists is_double_trip boolean not null default false,
  add column if not exists second_business_unit_id uuid references public.business_units(id) on delete restrict;

-- Старые рейсы остаются обычными: is_double_trip=false, второй БЕ нет.
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'rc_shipments_double_trip_pair'
      and conrelid = 'public.rc_shipments'::regclass
  ) then
    alter table public.rc_shipments
      add constraint rc_shipments_double_trip_pair check (
        (is_double_trip = false and second_business_unit_id is null)
        or
        (is_double_trip = true and second_business_unit_id is not null
          and second_business_unit_id <> business_unit_id)
      );
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'rc_shipments_driver_name_length'
      and conrelid = 'public.rc_shipments'::regclass
  ) then
    alter table public.rc_shipments
      add constraint rc_shipments_driver_name_length check (
        driver_name is null or length(btrim(driver_name)) between 2 and 180
      );
  end if;
end;
$$;

comment on column public.rc_shipments.driver_name is 'ФИО водителя, заполняется диспетчером';
comment on column public.rc_shipments.is_double_trip is 'Признак сдвоенного рейса через две БЕ';
comment on column public.rc_shipments.second_business_unit_id is 'Конечная БЕ для сдвоенного рейса; business_unit_id хранит промежуточную БЕ';

create index if not exists rc_shipments_second_business_unit_idx
  on public.rc_shipments(second_business_unit_id)
  where second_business_unit_id is not null;

-- Обе БЕ маршрута должны оставаться активными БЕ, а для обычного рейса
-- второе направление не допускается.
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
      raise exception 'В график можно добавить только активную бизнес-единицу.' using errcode = '23514';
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

drop trigger if exists rc_shipments_guard_be on public.rc_shipments;
create trigger rc_shipments_guard_be
  before insert or update of business_unit_id, second_business_unit_id, is_double_trip
  on public.rc_shipments
  for each row execute function public.guard_rc_shipment_business_unit();

-- Новые поля доступны диспетчеру вместе с прежними полями A, B, C, D, E, K, L.
-- Старший смены не получает возможность менять данные диспетчера.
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
    if (to_jsonb(new) - array[
      'business_unit_id','is_double_trip','second_business_unit_id','driver_name',
      'plan_time','trip_number','arrival_time','gate','vehicle_number','phone',
      'updated_by','updated_at','total_kdkz_stock','total_quantity'
    ]) is distinct from (to_jsonb(old) - array[
      'business_unit_id','is_double_trip','second_business_unit_id','driver_name',
      'plan_time','trip_number','arrival_time','gate','vehicle_number','phone',
      'updated_by','updated_at','total_kdkz_stock','total_quantity'
    ]) then
      raise exception 'Диспетчеру доступны только поля A, B, C, D, E, K, L, ФИО водителя и сдвоенный маршрут.' using errcode = '42501';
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

-- Обновление триггера write не требуется: он продолжает вызывать заменённую функцию.
notify pgrst, 'reload schema';
