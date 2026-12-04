-- 0030: return trucks from Transport Logistics appear in the RC daily shipment workspace.
-- Apply after 0029_rc_shipment_schedule_calendar_sync.sql.

begin;

alter table public.rc_shipments
  add column if not exists is_return_trip boolean not null default false,
  add column if not exists return_source_active boolean not null default true,
  add column if not exists transport_request_id uuid references public.transport_requests(id) on delete set null,
  add column if not exists return_request_no bigint,
  add column if not exists return_transport_date date;

comment on column public.rc_shipments.is_return_trip is
  'Возвратная машина из заявки транспортной логистики, следующая на РЦ на следующий календарный день.';
comment on column public.rc_shipments.transport_request_id is
  'Исходная заявка транспортной логистики для возвратного рейса.';
comment on column public.rc_shipments.return_source_active is
  'Возвратный рейс показывается в оперативной работе, пока исходная заявка не отменена и ведёт на РЦ.';

create unique index if not exists rc_shipments_transport_request_uidx
  on public.rc_shipments(transport_request_id)
  where transport_request_id is not null;
create index if not exists rc_shipments_return_date_idx
  on public.rc_shipments(shipment_date)
  where is_return_trip and return_source_active;

-- Synchronization is a narrow privileged operation: it may create/update only source metadata.
-- It never overwrites the dispatcher/shift fields in an existing shipment card.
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
begin
  if v_sync then
    if not public.rc_shipment_can_access() then
      raise exception 'Нет доступа к модулю отгрузки.' using errcode = '42501';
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

create or replace function public.sync_rc_return_shipments(
  p_from_date date,
  p_to_date date
)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_inserted integer := 0;
  v_updated integer := 0;
  v_deactivated integer := 0;
begin
  if p_from_date is null or p_to_date is null or p_to_date < p_from_date then
    raise exception 'Укажите корректный период синхронизации.' using errcode = '22007';
  end if;
  if p_to_date - p_from_date > 62 then
    raise exception 'За один раз можно синхронизировать не более 63 дней.' using errcode = '22023';
  end if;
  if not public.rc_shipment_can_access() then
    raise exception 'Нет доступа к синхронизации возвратных рейсов.' using errcode = '42501';
  end if;

  perform set_config('app.rc_return_trip_sync', 'on', true);

  with eligible as (
    select
      r.id as request_id,
      r.request_no,
      r.transport_date,
      r.business_unit_id as customer_business_unit_id
    from public.transport_requests r
    join public.business_units customer_be
      on customer_be.id = r.business_unit_id
      and customer_be.kind = 'BE'
      and customer_be.is_active = true
    where r.transport_date between (p_from_date - 1) and (p_to_date - 1)
      and r.status <> 'cancelled'
      and (
        exists (
          select 1 from public.business_units rc
          where rc.id = r.to_unit_id and rc.kind = 'RC'
        )
        or (
          r.to_unit_id is null
          and nullif(btrim(coalesce(r.to_other_address, '')), '') is not null
          and exists (
            select 1 from public.business_units rc
            where rc.kind = 'RC'
              and nullif(btrim(coalesce(rc.address, '')), '') is not null
              and regexp_replace(lower(btrim(rc.address)), '\s+', ' ', 'g') =
                  regexp_replace(lower(btrim(r.to_other_address)), '\s+', ' ', 'g')
          )
        )
      )
  ), upserted as (
    insert into public.rc_shipments as current_shipment (
      shipment_date, business_unit_id, is_extra, is_return_trip, return_source_active,
      transport_request_id, return_request_no, return_transport_date
    )
    select
      e.transport_date + 1,
      e.customer_business_unit_id,
      false,
      true,
      true,
      e.request_id,
      e.request_no,
      e.transport_date
    from eligible e
    on conflict (transport_request_id) where transport_request_id is not null
    do update set
      shipment_date = excluded.shipment_date,
      business_unit_id = excluded.business_unit_id,
      is_return_trip = true,
      return_source_active = true,
      return_request_no = excluded.return_request_no,
      return_transport_date = excluded.return_transport_date,
      updated_by = auth.uid(),
      updated_at = now()
    where (
      current_shipment.shipment_date,
      current_shipment.business_unit_id,
      current_shipment.is_return_trip,
      current_shipment.return_source_active,
      current_shipment.return_request_no,
      current_shipment.return_transport_date
    ) is distinct from (
      excluded.shipment_date,
      excluded.business_unit_id,
      true,
      true,
      excluded.return_request_no,
      excluded.return_transport_date
    )
    returning (current_shipment.xmax = 0) as was_inserted
  )
  select
    count(*) filter (where was_inserted)::integer,
    count(*) filter (where not was_inserted)::integer
  into v_inserted, v_updated
  from upserted;

  update public.rc_shipments s
  set return_source_active = false,
      updated_by = auth.uid(),
      updated_at = now()
  where s.is_return_trip = true
    and s.transport_request_id is not null
    and s.return_source_active = true
    and (
      s.shipment_date between p_from_date and p_to_date
      or s.return_transport_date between (p_from_date - 1) and (p_to_date - 1)
    )
    and not exists (
      select 1
      from public.transport_requests r
      join public.business_units customer_be
        on customer_be.id = r.business_unit_id
        and customer_be.kind = 'BE'
        and customer_be.is_active = true
      where r.id = s.transport_request_id
        and r.transport_date between (p_from_date - 1) and (p_to_date - 1)
        and r.status <> 'cancelled'
        and (
          exists (
            select 1 from public.business_units rc
            where rc.id = r.to_unit_id and rc.kind = 'RC'
          )
          or (
            r.to_unit_id is null
            and nullif(btrim(coalesce(r.to_other_address, '')), '') is not null
            and exists (
              select 1 from public.business_units rc
              where rc.kind = 'RC'
                and nullif(btrim(coalesce(rc.address, '')), '') is not null
                and regexp_replace(lower(btrim(rc.address)), '\s+', ' ', 'g') =
                    regexp_replace(lower(btrim(r.to_other_address)), '\s+', ' ', 'g')
            )
          )
        )
    );
  get diagnostics v_deactivated = row_count;

  return jsonb_build_object(
    'inserted', v_inserted,
    'updated', v_updated,
    'deactivated', v_deactivated,
    'from_date', p_from_date,
    'to_date', p_to_date
  );
end;
$$;

revoke all on function public.sync_rc_return_shipments(date, date) from public;
grant execute on function public.sync_rc_return_shipments(date, date) to authenticated;

notify pgrst, 'reload schema';

commit;
