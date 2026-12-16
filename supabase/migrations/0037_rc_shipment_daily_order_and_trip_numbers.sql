-- 0037: independent display ordering and safe inline trip-number updates in the RC daily list.
-- Apply after 0036_rc_shipment_move_trip.sql.

begin;

alter table public.rc_shipments
  add column if not exists display_order integer;

comment on column public.rc_shipments.display_order is
  'Порядок отображения рейса в списке выбранного дня; не связан с порядком машин в графике.';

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
  v_order boolean := coalesce(current_setting('app.rc_shipment_order', true), '') = 'on';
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

  -- Display-order changes are only allowed through the dedicated RPC below.
  -- The RPC validates dispatcher-level access and checks the complete day's row set.
  if v_order then
    if not public.rc_shipment_can_edit_dispatcher_fields() then
      raise exception 'Недостаточно прав для изменения порядка рейсов.' using errcode = '42501';
    end if;
    if tg_op <> 'UPDATE' or old.moved_to_shipment_id is not null then
      raise exception 'Нельзя менять порядок исторической или отсутствующей карточки рейса.' using errcode = '55000';
    end if;
    if (to_jsonb(new) - array['display_order','updated_by','updated_at'])
       is distinct from (to_jsonb(old) - array['display_order','updated_by','updated_at']) then
      raise exception 'Операция изменения порядка не может менять другие поля рейса.' using errcode = '42501';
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

create or replace function public.reorder_rc_shipment_day(
  p_shipment_date date,
  p_shipment_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_expected_count integer;
  v_updated_count integer;
  v_requested_count integer;
  v_distinct_count integer;
begin
  if auth.uid() is null then
    raise exception 'Требуется авторизация.' using errcode = '42501';
  end if;
  if not public.rc_shipment_can_edit_dispatcher_fields() then
    raise exception 'Изменять порядок рейсов может только диспетчер или администратор РЦ.' using errcode = '42501';
  end if;
  if p_shipment_date is null or p_shipment_ids is null then
    raise exception 'Укажите дату и последовательность рейсов.' using errcode = '22023';
  end if;

  v_requested_count := cardinality(p_shipment_ids);
  select count(*)::integer
    into v_distinct_count
    from (select distinct requested_id from unnest(p_shipment_ids) as ids(requested_id)) unique_ids;
  if v_requested_count = 0 or v_requested_count <> v_distinct_count then
    raise exception 'Список рейсов пуст или содержит повторяющиеся записи.' using errcode = '22023';
  end if;

  -- Serialize order changes for one date so two dispatchers cannot silently overwrite each other.
  perform pg_advisory_xact_lock(hashtext('rc_shipment_day_order'), hashtext(p_shipment_date::text));

  select count(*)::integer
    into v_expected_count
    from public.rc_shipments s
   where s.shipment_date = p_shipment_date
     and s.return_source_active = true
     and s.moved_to_date is null;

  if v_expected_count <> v_requested_count then
    raise exception 'Список рейсов на выбранную дату изменился. Обновите данные и повторите перестановку.' using errcode = '40001';
  end if;

  if exists (
    select 1
      from unnest(p_shipment_ids) as requested(requested_id)
      left join public.rc_shipments s
        on s.id = requested.requested_id
       and s.shipment_date = p_shipment_date
       and s.return_source_active = true
       and s.moved_to_date is null
     where s.id is null
  ) then
    raise exception 'В последовательности есть рейс, который уже перенесён, удалён или относится к другой дате.' using errcode = '40001';
  end if;

  perform set_config('app.rc_shipment_order', 'on', true);
  update public.rc_shipments s
     set display_order = requested.position::integer
    from unnest(p_shipment_ids) with ordinality as requested(requested_id, position)
   where s.id = requested.requested_id
     and s.shipment_date = p_shipment_date
     and s.return_source_active = true
     and s.moved_to_date is null;
  get diagnostics v_updated_count = row_count;
  perform set_config('app.rc_shipment_order', 'off', true);

  if v_updated_count <> v_expected_count then
    raise exception 'Не все рейсы удалось переставить. Обновите страницу и повторите действие.' using errcode = '40001';
  end if;

  return jsonb_build_object('status', 'saved', 'updated', v_updated_count);
end;
$$;

revoke all on function public.reorder_rc_shipment_day(date, uuid[]) from public, anon;
grant execute on function public.reorder_rc_shipment_day(date, uuid[]) to authenticated;

create or replace function public.update_rc_shipment_trip_numbers(
  p_shipment_date date,
  p_rows jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item jsonb;
  v_id uuid;
  v_current public.rc_shipments%rowtype;
  v_original text;
  v_next text;
  v_conflicts jsonb := '[]'::jsonb;
  v_count integer;
  v_updated_count integer := 0;
begin
  if auth.uid() is null then
    raise exception 'Требуется авторизация.' using errcode = '42501';
  end if;
  if not public.rc_shipment_can_edit_dispatcher_fields() then
    raise exception 'Изменять номера рейсов может только диспетчер или администратор РЦ.' using errcode = '42501';
  end if;
  if p_shipment_date is null or p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Некорректный список номеров рейсов.' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_rows);
  if v_count < 1 or v_count > 100 then
    raise exception 'За одну операцию можно изменить от 1 до 100 номеров рейсов.' using errcode = '22023';
  end if;

  if (
    select count(distinct (item ->> 'id'))
      from jsonb_array_elements(p_rows) as rows(item)
  ) <> v_count then
    raise exception 'Список содержит повторяющиеся рейсы.' using errcode = '22023';
  end if;

  -- Lock every row and validate all originals before changing anything. This keeps
  -- multi-row sequence assignment atomic and prevents overwriting another operator's edit.
  for v_item in select value from jsonb_array_elements(p_rows) loop
    if not (v_item ? 'id') or not (v_item ? 'original_trip_number') or not (v_item ? 'trip_number') then
      raise exception 'В строке отсутствуют обязательные поля номера рейса.' using errcode = '22023';
    end if;
    v_id := (v_item ->> 'id')::uuid;
    v_original := case when v_item -> 'original_trip_number' = 'null'::jsonb then null else v_item ->> 'original_trip_number' end;
    v_next := nullif(btrim(v_item ->> 'trip_number'), '');
    if v_next is not null and length(v_next) > 80 then
      raise exception 'Номер рейса не должен превышать 80 символов.' using errcode = '22023';
    end if;

    select * into v_current
      from public.rc_shipments s
     where s.id = v_id
       and s.shipment_date = p_shipment_date
       and s.return_source_active = true
       and s.moved_to_date is null
     for update;
    if not found then
      raise exception 'Один из рейсов уже перенесён, удалён или относится к другой дате. Обновите список.' using errcode = '40001';
    end if;

    if v_current.trip_number is distinct from v_original then
      v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object(
        'id', v_id,
        'current_trip_number', v_current.trip_number
      ));
    end if;
  end loop;

  if jsonb_array_length(v_conflicts) > 0 then
    return jsonb_build_object('status', 'conflict', 'conflicts', v_conflicts);
  end if;

  for v_item in select value from jsonb_array_elements(p_rows) loop
    v_id := (v_item ->> 'id')::uuid;
    v_next := nullif(btrim(v_item ->> 'trip_number'), '');
    update public.rc_shipments s
       set trip_number = v_next
     where s.id = v_id
       and s.trip_number is distinct from v_next;
    if found then v_updated_count := v_updated_count + 1; end if;
  end loop;

  return jsonb_build_object('status', case when v_updated_count = 0 then 'unchanged' else 'saved' end, 'updated', v_updated_count);
end;
$$;

revoke all on function public.update_rc_shipment_trip_numbers(date, jsonb) from public, anon;
grant execute on function public.update_rc_shipment_trip_numbers(date, jsonb) to authenticated;

notify pgrst, 'reload schema';

commit;
