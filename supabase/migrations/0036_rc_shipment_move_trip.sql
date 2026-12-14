-- 0036: safe move of RC shipment cards between dates.
-- Keeps an archived source card on the original date and creates a full copy on the target date.
-- Apply after 0035_rc_shipment_concurrent_field_updates.sql.

begin;

alter table public.rc_shipments
  add column if not exists moved_from_shipment_id uuid references public.rc_shipments(id) on delete set null,
  add column if not exists moved_to_shipment_id uuid references public.rc_shipments(id) on delete set null,
  add column if not exists moved_from_date date,
  add column if not exists moved_to_date date;

create index if not exists rc_shipments_moved_from_idx
  on public.rc_shipments(moved_from_shipment_id) where moved_from_shipment_id is not null;
create index if not exists rc_shipments_moved_to_idx
  on public.rc_shipments(moved_to_shipment_id) where moved_to_shipment_id is not null;

comment on column public.rc_shipments.moved_from_shipment_id is
  'Предыдущая карточка, из которой этот рейс был перенесён.';
comment on column public.rc_shipments.moved_to_shipment_id is
  'Новая карточка, в которую перенесён этот рейс; исходная карточка остаётся в истории.';
comment on column public.rc_shipments.moved_from_date is
  'Исходная дата рейса для карточки, созданной переносом.';
comment on column public.rc_shipments.moved_to_date is
  'Новая дата рейса для сохранённой исходной карточки.';

-- A move copies an existing row, so it must also work when its previously valid
-- business unit has since been deactivated. Only the authorized move RPC enables this mode.
create or replace function public.guard_rc_shipment_business_unit()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  -- A move copies an existing route and may legitimately preserve a historical
  -- business unit that has since been deactivated. The move RPC sets this flag
  -- only after checking the caller's role and locking the source shipment.
  if tg_table_name = 'rc_shipments'
     and coalesce(current_setting('app.rc_shipment_move', true), '') = 'on' then
    return new;
  end if;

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

-- Extend the existing write guard with a narrowly scoped internal move mode.
-- The return-trip synchronizer must not rewrite an archived source card after it was moved.
create or replace function public.guard_rc_shipment_write()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_all boolean := public.rc_shipment_can_manage_all();
  v_dispatcher boolean := public.rc_shipment_can_edit_dispatcher_fields();
  v_shift boolean := public.rc_shipment_can_edit_shift_fields();
  v_sync boolean := coalesce(current_setting('app.rc_return_trip_sync', true), '') = 'on';
  v_move boolean := coalesce(current_setting('app.rc_shipment_move', true), '') = 'on';
begin
  if v_sync then
    if not public.rc_shipment_can_access() then
      raise exception 'Нет доступа к модулю отгрузки.' using errcode = '42501';
    end if;

    -- A moved source is a historical card. Keep it visible and do not let
    -- automatic return-trip synchronization change its date or source metadata.
    if tg_op = 'UPDATE' and old.moved_to_shipment_id is not null then
      return old;
    end if;

    if tg_op = 'INSERT' then
      if not new.is_return_trip or new.transport_request_id is null
        or new.is_extra or new.schedule_id is not null or new.scheduled_sequence is not null
        or new.is_double_trip or new.second_business_unit_id is not null
        or new.plan_time is not null or new.trip_number is not null or new.arrival_time is not null
        or new.gate is not null or new.loading_start is not null or new.loading_end is not null
        or new.departure_time is not null or new.loader_id is not null
        or new.vehicle_number is not null or new.phone is not null or new.driver_name is not null
        or new.kdkz is not null or new.im_stock is not null or new.kdk is not null
        or new.auto_fill_move is not null then
        raise exception 'Некорректная исходная запись возвратного рейса.' using errcode = '42501';
      end if;
      new.created_by := auth.uid();
      new.created_at := now();
      new.updated_by := auth.uid();
      new.updated_at := now();
      return new;
    end if;

    if not old.is_return_trip or not new.is_return_trip
      or new.transport_request_id is distinct from old.transport_request_id then
      raise exception 'Нельзя менять источник возвратного рейса.' using errcode = '42501';
    end if;
    if (to_jsonb(new) - array[
      'shipment_date','business_unit_id','is_return_trip','return_source_active',
      'transport_request_id','return_request_no','return_transport_date',
      'updated_by','updated_at','total_kdkz_stock','total_quantity'
    ]) is distinct from (to_jsonb(old) - array[
      'shipment_date','business_unit_id','is_return_trip','return_source_active',
      'transport_request_id','return_request_no','return_transport_date',
      'updated_by','updated_at','total_kdkz_stock','total_quantity'
    ]) then
      raise exception 'Синхронизация может менять только дату, БЕ заказчика и сведения исходной заявки.' using errcode = '42501';
    end if;
    new.updated_by := auth.uid();
    new.updated_at := now();
    return new;
  end if;

  -- This branch is reachable only from move_rc_shipment(), which validates
  -- the authenticated dispatcher/admin before enabling the transaction-local flag.
  if v_move then
    if not public.rc_shipment_can_create() then
      raise exception 'Недостаточно прав для переноса рейса.' using errcode = '42501';
    end if;
    if tg_op = 'INSERT' then
      new.created_by := auth.uid();
      new.created_at := now();
    end if;
    new.updated_by := auth.uid();
    new.updated_at := now();
    return new;
  end if;

  if tg_op = 'INSERT' then
    if not public.rc_shipment_can_create() then
      raise exception 'Недостаточно прав для добавления рейса отгрузки.' using errcode = '42501';
    end if;
    if new.is_return_trip or new.transport_request_id is not null then
      raise exception 'Возвратные рейсы создаются из заявок транспортной логистики.' using errcode = '42501';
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

  if tg_op = 'UPDATE' and old.moved_to_shipment_id is not null then
    raise exception 'Перенесённая исходная карточка доступна только для просмотра.' using errcode = '55000';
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

-- Atomically clone all operational values to a new date and mark the source row as archived.
create or replace function public.move_rc_shipment(
  p_shipment_id uuid,
  p_target_date date
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_source public.rc_shipments%rowtype;
  v_new_id uuid;
  v_new_schedule_id uuid := null;
  v_new_sequence integer := null;
  v_schedule_machine_count integer := null;
  v_trip_number text;
  v_archived_trip_number text;
begin
  if auth.uid() is null then
    raise exception 'Требуется авторизация.' using errcode = '42501';
  end if;
  if not public.rc_shipment_can_create() then
    raise exception 'Перенос рейса доступен диспетчеру и администраторам РЦ.' using errcode = '42501';
  end if;
  if p_shipment_id is null or p_target_date is null then
    raise exception 'Укажите рейс и новую дату.' using errcode = '22023';
  end if;

  select * into v_source
  from public.rc_shipments
  where id = p_shipment_id
  for update;

  if not found then
    raise exception 'Рейс не найден.' using errcode = 'P0002';
  end if;
  if v_source.return_source_active is false then
    raise exception 'Неактивный возвратный рейс нельзя переносить.' using errcode = '22023';
  end if;
  if v_source.moved_to_shipment_id is not null then
    raise exception 'Эта карточка уже перенесена. Откройте актуальную карточку на новой дате.' using errcode = '22023';
  end if;
  if p_target_date = v_source.shipment_date then
    raise exception 'Выберите дату, отличную от исходной.' using errcode = '22023';
  end if;

  -- Keep the moved copy attached to a free matching schedule slot when possible.
  -- If the target day has a different weekday/route or all slots are occupied,
  -- the copy remains a manual, non-schedule-linked shipment.
  if v_source.schedule_id is not null and not v_source.is_extra and not v_source.is_return_trip then
    select s.id, s.machine_count
      into v_new_schedule_id, v_schedule_machine_count
    from public.rc_shipment_schedules s
    where s.id = v_source.schedule_id
      and s.is_active = true
      and s.weekday = extract(isodow from p_target_date)::integer
      and s.business_unit_id = coalesce(v_source.second_business_unit_id, v_source.business_unit_id)
      and s.is_double_trip = v_source.is_double_trip
      and s.intermediate_business_unit_id is not distinct from
        (case when v_source.is_double_trip then v_source.business_unit_id else null end)
      and s.is_refrigerated = v_source.is_refrigerated;

    if v_new_schedule_id is not null then
      select seq.n into v_new_sequence
      from generate_series(1, coalesce(v_schedule_machine_count, 0)) as seq(n)
      where not exists (
        select 1 from public.rc_shipments existing
        where existing.shipment_date = p_target_date
          and existing.schedule_id = v_new_schedule_id
          and existing.scheduled_sequence = seq.n
      )
      order by seq.n
      limit 1;
      if v_new_sequence is null then
        v_new_schedule_id := null;
      end if;
    end if;
  end if;

  v_trip_number := v_source.trip_number;
  if nullif(btrim(v_trip_number), '') is null then
    v_archived_trip_number := 'ADC_' || left(replace(v_source.id::text, '-', ''), 12);
  elsif left(v_trip_number, 4) = 'ADC_' then
    v_archived_trip_number := v_trip_number;
  else
    v_archived_trip_number := 'ADC_' || left(v_trip_number, 76);
  end if;

  perform set_config('app.rc_shipment_move', 'on', true);

  insert into public.rc_shipments (
    shipment_date, business_unit_id, is_double_trip, second_business_unit_id, driver_name,
    schedule_id, scheduled_sequence, is_extra, is_refrigerated, is_not_redeemed,
    is_return_trip, return_source_active, transport_request_id, return_request_no, return_transport_date,
    plan_time, trip_number, arrival_time, gate, loading_start, loading_end, departure_time,
    loader_id, vehicle_number, phone, kdkz, im_stock, kdk, auto_fill_move,
    moved_from_shipment_id, moved_from_date
  ) values (
    p_target_date, v_source.business_unit_id, v_source.is_double_trip, v_source.second_business_unit_id, v_source.driver_name,
    v_new_schedule_id, v_new_sequence, v_source.is_extra, v_source.is_refrigerated, v_source.is_not_redeemed,
    v_source.is_return_trip, v_source.return_source_active, null, v_source.return_request_no, v_source.return_transport_date,
    v_source.plan_time, v_trip_number, v_source.arrival_time, v_source.gate, v_source.loading_start, v_source.loading_end, v_source.departure_time,
    v_source.loader_id, v_source.vehicle_number, v_source.phone, v_source.kdkz, v_source.im_stock, v_source.kdk, v_source.auto_fill_move,
    v_source.id, v_source.shipment_date
  ) returning id into v_new_id;

  update public.rc_shipments
  set trip_number = v_archived_trip_number,
      moved_to_shipment_id = v_new_id,
      moved_to_date = p_target_date
  where id = v_source.id;

  perform set_config('app.rc_shipment_move', 'off', true);

  return jsonb_build_object(
    'status', 'moved',
    'source_shipment_id', v_source.id,
    'new_shipment_id', v_new_id,
    'from_date', v_source.shipment_date,
    'to_date', p_target_date,
    'trip_number', v_trip_number,
    'archived_trip_number', v_archived_trip_number
  );
end;
$$;

revoke all on function public.move_rc_shipment(uuid, date) from public, anon;
grant execute on function public.move_rc_shipment(uuid, date) to authenticated;

-- The schedule synchronizer must not overwrite either the preserved source card
-- or its moved copy on subsequent calendar loads.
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
    where current_shipment.moved_to_shipment_id is null
      and current_shipment.moved_from_shipment_id is null
      and (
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
