-- ПУЛЬС PATCH-41: персональные настройки уведомлений и события отгрузки РЦ.
-- Применять после 0031_dockslot_integration.sql.

begin;

-- Отдельная строка настроек на каждого пользователя. Все события включены по умолчанию,
-- чтобы сохранить действующее поведение уведомлений для существующих пользователей.
create table if not exists public.user_notification_preferences (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  request_created boolean not null default true,
  request_changed boolean not null default true,
  request_deleted boolean not null default true,
  arrival boolean not null default true,
  gate_assigned boolean not null default true,
  loading_started boolean not null default true,
  loading_finished boolean not null default true,
  departure boolean not null default true,
  updated_at timestamptz not null default now()
);

alter table public.user_notification_preferences enable row level security;
revoke all on public.user_notification_preferences from anon, authenticated;
grant select, insert, update on public.user_notification_preferences to authenticated;

drop policy if exists "users read own notification preferences" on public.user_notification_preferences;
create policy "users read own notification preferences"
  on public.user_notification_preferences for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "users insert own notification preferences" on public.user_notification_preferences;
create policy "users insert own notification preferences"
  on public.user_notification_preferences for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists "users update own notification preferences" on public.user_notification_preferences;
create policy "users update own notification preferences"
  on public.user_notification_preferences for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Materialize defaults for existing accounts; future accounts inherit the same defaults
-- through the table column defaults when they first save their preferences.
insert into public.user_notification_preferences(user_id)
select p.id from public.profiles p
on conflict (user_id) do nothing;

-- Expand the type constraint while retaining the legacy values on historical rows.
alter table public.user_notifications
  drop constraint if exists user_notifications_notification_type_check;
alter table public.user_notifications
  add constraint user_notifications_notification_type_check
  check (notification_type in (
    'new_request', 'request_cancelled', 'request_updated', 'status_changed',
    'request_created', 'request_changed', 'request_deleted',
    'arrival', 'gate_assigned', 'loading_started', 'loading_finished', 'departure'
  ));

create or replace function public.user_notification_preference_enabled(
  p_user_id uuid,
  p_event_key text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select case p_event_key
      when 'request_created' then pref.request_created
      when 'request_changed' then pref.request_changed
      when 'request_deleted' then pref.request_deleted
      when 'arrival' then pref.arrival
      when 'gate_assigned' then pref.gate_assigned
      when 'loading_started' then pref.loading_started
      when 'loading_finished' then pref.loading_finished
      when 'departure' then pref.departure
      else true
    end
    from public.user_notification_preferences pref
    where pref.user_id = p_user_id
  ), true)
$$;
revoke all on function public.user_notification_preference_enabled(uuid,text) from public, anon, authenticated;

-- Centralized insertion point: both the in-app notification and the existing push webhook
-- are created only when the recipient has enabled the corresponding event.
create or replace function public.create_user_notification_if_enabled(
  p_user_id uuid,
  p_request_id uuid,
  p_notification_type text,
  p_event_key text,
  p_title text,
  p_body text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user_id is null then return; end if;
  if not public.user_notification_preference_enabled(p_user_id, p_event_key) then return; end if;

  insert into public.user_notifications(user_id, request_id, notification_type, title, body)
  values (p_user_id, p_request_id, p_notification_type, p_title, p_body);
end;
$$;
revoke all on function public.create_user_notification_if_enabled(uuid,uuid,text,text,text,text) from public, anon, authenticated;

-- Transport request events: create, update and hard delete.
create or replace function public.notify_transport_request_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_date text;
  v_title text;
  v_body text;
begin
  if tg_op = 'DELETE' then
    v_date := to_char(old.transport_date, 'DD.MM.YYYY');
    v_title := 'Транспортная заявка удалена';
    v_body := 'Заявка №' || old.request_no::text || ' на ' || v_date || ' удалена.';

    if v_actor is not distinct from old.requester_id then
      perform public.create_user_notification_if_enabled(
        p.id, null, 'request_deleted', 'request_deleted', v_title, v_body
      )
      from public.profiles p
      where p.is_active = true
        and p.id is distinct from v_actor
        and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin');
    elsif old.requester_id is distinct from v_actor then
      perform public.create_user_notification_if_enabled(
        old.requester_id, null, 'request_deleted', 'request_deleted', v_title, v_body
      );
    end if;
    return old;
  end if;

  v_date := to_char(new.transport_date, 'DD.MM.YYYY');

  if tg_op = 'INSERT' then
    v_title := 'Новая транспортная заявка';
    v_body := 'Заявка №' || new.request_no::text || ' на ' || v_date || ' создана.';

    perform public.create_user_notification_if_enabled(
      p.id, new.id, 'request_created', 'request_created', v_title, v_body
    )
    from public.profiles p
    where p.is_active = true
      and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin')
      and p.id is distinct from v_actor;

    if new.requester_id is distinct from v_actor then
      perform public.create_user_notification_if_enabled(
        new.requester_id, new.id, 'request_created', 'request_created',
        'Заявка создана от вашего имени',
        'Заявка №' || new.request_no::text || ' на ' || v_date || ' создана.'
      );
    end if;
    return new;
  end if;

  -- A cancellation removes the request from active work and is grouped with
  -- the user's "Удаление заявки" preference. Other edits/status changes use request_changed.
  if new.status is distinct from old.status and new.status::text = 'cancelled' then
    v_title := 'Заявка отменена';
    v_body := 'Заявка №' || new.request_no::text || ' на ' || v_date || ' отменена.';
    if v_actor is not distinct from old.requester_id then
      v_title := 'Заявка отменена заказчиком';
      perform public.create_user_notification_if_enabled(
        p.id, new.id, 'request_deleted', 'request_deleted', v_title, v_body
      )
      from public.profiles p
      where p.is_active = true
        and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin')
        and p.id is distinct from v_actor;
    elsif new.requester_id is distinct from v_actor then
      perform public.create_user_notification_if_enabled(
        new.requester_id, new.id, 'request_deleted', 'request_deleted',
        v_title, v_body
      );
    end if;
  elsif new.requester_id is distinct from v_actor then
    perform public.create_user_notification_if_enabled(
      new.requester_id, new.id, 'request_changed', 'request_changed',
      'Изменена транспортная заявка',
      'По заявке №' || new.request_no::text || ' на ' || v_date || ' внесены изменения.'
    );
  else
    if v_actor is not distinct from new.requester_id then
      v_title := 'Заказчик изменил заявку';
      v_body := 'В заявке №' || new.request_no::text || ' на ' || v_date || ' внесены изменения.';
    else
      v_title := 'Изменена транспортная заявка';
      v_body := 'По заявке №' || new.request_no::text || ' на ' || v_date || ' внесены изменения.';
    end if;
    perform public.create_user_notification_if_enabled(
      p.id, new.id, 'request_changed', 'request_changed', v_title, v_body
    )
    from public.profiles p
    where p.is_active = true
      and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin')
      and p.id is distinct from v_actor;
  end if;

  return new;
end;
$$;
revoke all on function public.notify_transport_request_change() from public, anon, authenticated;

drop trigger if exists transport_request_create_notifications on public.transport_requests;
create trigger transport_request_create_notifications
after insert or update on public.transport_requests
for each row execute function public.notify_transport_request_change();

drop trigger if exists transport_request_delete_notifications on public.transport_requests;
create trigger transport_request_delete_notifications
after delete on public.transport_requests
for each row execute function public.notify_transport_request_change();

-- RC milestones are generated when the corresponding field is first populated.
-- The recipients are active users whose portal roles have access to the RC workspace.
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
        and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin');
    end if;
    if new.gate is not null then
      perform public.create_user_notification_if_enabled(
        p.id, v_request_id, 'gate_assigned', 'gate_assigned', 'Назначены ворота',
        'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): назначены ворота ' || new.gate || '.'
      ) from public.profiles p
      where p.is_active = true and p.id is distinct from v_actor
        and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin');
    end if;
    if new.loading_start is not null then
      perform public.create_user_notification_if_enabled(
        p.id, v_request_id, 'loading_started', 'loading_started', 'Началась загрузка',
        'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): начало загрузки ' || new.loading_start || '.'
      ) from public.profiles p
      where p.is_active = true and p.id is distinct from v_actor
        and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin');
    end if;
    if new.loading_end is not null then
      perform public.create_user_notification_if_enabled(
        p.id, v_request_id, 'loading_finished', 'loading_finished', 'Загрузка окончена',
        'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): окончание загрузки ' || new.loading_end || '.'
      ) from public.profiles p
      where p.is_active = true and p.id is distinct from v_actor
        and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin');
    end if;
    if new.departure_time is not null then
      perform public.create_user_notification_if_enabled(
        p.id, v_request_id, 'departure', 'departure', 'Машина убыла из РЦ',
        'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): время убытия ' || new.departure_time || '.'
      ) from public.profiles p
      where p.is_active = true and p.id is distinct from v_actor
        and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin');
    end if;
    return new;
  end if;

  if old.arrival_time is null and new.arrival_time is not null then
    perform public.create_user_notification_if_enabled(
      p.id, v_request_id, 'arrival', 'arrival', 'Прибытие машины в РЦ',
      'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): время приезда ' || new.arrival_time || '.'
    ) from public.profiles p
    where p.is_active = true and p.id is distinct from v_actor
      and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin');
  end if;
  if old.gate is null and new.gate is not null then
    perform public.create_user_notification_if_enabled(
      p.id, v_request_id, 'gate_assigned', 'gate_assigned', 'Назначены ворота',
      'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): назначены ворота ' || new.gate || '.'
    ) from public.profiles p
    where p.is_active = true and p.id is distinct from v_actor
      and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin');
  end if;
  if old.loading_start is null and new.loading_start is not null then
    perform public.create_user_notification_if_enabled(
      p.id, v_request_id, 'loading_started', 'loading_started', 'Началась загрузка',
      'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): начало загрузки ' || new.loading_start || '.'
    ) from public.profiles p
    where p.is_active = true and p.id is distinct from v_actor
      and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin');
  end if;
  if old.loading_end is null and new.loading_end is not null then
    perform public.create_user_notification_if_enabled(
      p.id, v_request_id, 'loading_finished', 'loading_finished', 'Загрузка окончена',
      'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): окончание загрузки ' || new.loading_end || '.'
    ) from public.profiles p
    where p.is_active = true and p.id is distinct from v_actor
      and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin');
  end if;
  if old.departure_time is null and new.departure_time is not null then
    perform public.create_user_notification_if_enabled(
      p.id, v_request_id, 'departure', 'departure', 'Машина убыла из РЦ',
      'Рейс №' || v_trip || ' (' || v_route || ', ' || v_date || '): время убытия ' || new.departure_time || '.'
    ) from public.profiles p
    where p.is_active = true and p.id is distinct from v_actor
      and coalesce(p.portal_role, p.role::text) in ('dispatcher','admin','super_admin');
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
