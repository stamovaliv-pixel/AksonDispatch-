-- ПУЛЬС PATCH-42: доступ СБРЦ (наблюдатель) к уведомлениям и событиям РЦ.
-- Применять после 0032_user_notification_preferences_and_rc_events.sql.
-- Права на модули и транспортные уведомления не меняются.

begin;

create or replace function public.notify_rc_shipment_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_date text;
  v_route text;
  v_trip text;
  v_request_id uuid;
begin
  v_date := to_char(new.shipment_date, 'DD.MM.YYYY');
  v_route := coalesce((
    select coalesce(bu.code || ' — ', '') || bu.name
    from public.business_units bu
    where bu.id = new.business_unit_id
  ), 'РЦ');
  v_trip := coalesce(nullif(new.trip_number, ''), new.id::text);
  v_request_id := new.transport_request_id;

  if tg_op = 'INSERT' then
    if new.arrival_time is not null then
      perform public.create_user_notification_if_enabled(
        p.id, v_request_id, 'arrival', 'arrival', 'Прибытие машины в РЦ',
        'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): время приезда ' || new.arrival_time || '.'
      ) from public.profiles p
      where p.is_active = true and p.id is distinct from v_actor
        and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin','security');
    end if;
    if new.gate is not null then
      perform public.create_user_notification_if_enabled(
        p.id, v_request_id, 'gate_assigned', 'gate_assigned', 'Назначены ворота',
        'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): назначены ворота ' || new.gate || '.'
      ) from public.profiles p
      where p.is_active = true and p.id is distinct from v_actor
        and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin','security');
    end if;
    if new.loading_start is not null then
      perform public.create_user_notification_if_enabled(
        p.id, v_request_id, 'loading_started', 'loading_started', 'Началась загрузка',
        'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): начало загрузки ' || new.loading_start || '.'
      ) from public.profiles p
      where p.is_active = true and p.id is distinct from v_actor
        and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin','security');
    end if;
    if new.loading_end is not null then
      perform public.create_user_notification_if_enabled(
        p.id, v_request_id, 'loading_finished', 'loading_finished', 'Загрузка окончена',
        'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): окончание загрузки ' || new.loading_end || '.'
      ) from public.profiles p
      where p.is_active = true and p.id is distinct from v_actor
        and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin','security');
    end if;
    if new.departure_time is not null then
      perform public.create_user_notification_if_enabled(
        p.id, v_request_id, 'departure', 'departure', 'Машина убыла из РЦ',
        'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): время убытия ' || new.departure_time || '.'
      ) from public.profiles p
      where p.is_active = true and p.id is distinct from v_actor
        and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin','security');
    end if;
    return new;
  end if;

  if old.arrival_time is null and new.arrival_time is not null then
    perform public.create_user_notification_if_enabled(
      p.id, v_request_id, 'arrival', 'arrival', 'Прибытие машины в РЦ',
      'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): время приезда ' || new.arrival_time || '.'
    ) from public.profiles p
    where p.is_active = true and p.id is distinct from v_actor
      and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin','security');
  end if;
  if old.gate is null and new.gate is not null then
    perform public.create_user_notification_if_enabled(
      p.id, v_request_id, 'gate_assigned', 'gate_assigned', 'Назначены ворота',
      'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): назначены ворота ' || new.gate || '.'
    ) from public.profiles p
    where p.is_active = true and p.id is distinct from v_actor
      and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin','security');
  end if;
  if old.loading_start is null and new.loading_start is not null then
    perform public.create_user_notification_if_enabled(
      p.id, v_request_id, 'loading_started', 'loading_started', 'Началась загрузка',
      'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): начало загрузки ' || new.loading_start || '.'
    ) from public.profiles p
    where p.is_active = true and p.id is distinct from v_actor
      and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin','security');
  end if;
  if old.loading_end is null and new.loading_end is not null then
    perform public.create_user_notification_if_enabled(
      p.id, v_request_id, 'loading_finished', 'loading_finished', 'Загрузка окончена',
      'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): окончание загрузки ' || new.loading_end || '.'
    ) from public.profiles p
    where p.is_active = true and p.id is distinct from v_actor
      and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin','security');
  end if;
  if old.departure_time is null and new.departure_time is not null then
    perform public.create_user_notification_if_enabled(
      p.id, v_request_id, 'departure', 'departure', 'Машина убыла из РЦ',
      'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): время убытия ' || new.departure_time || '.'
    ) from public.profiles p
    where p.is_active = true and p.id is distinct from v_actor
      and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin','security');
  end if;

  return new;
end;
$$;
revoke all on function public.notify_rc_shipment_event() from public, anon, authenticated;

drop trigger if exists rc_shipment_event_notifications on public.rc_shipments;
create trigger rc_shipment_event_notifications
after insert or update on public.rc_shipments
for each row execute function public.notify_rc_shipment_event();

commit;
