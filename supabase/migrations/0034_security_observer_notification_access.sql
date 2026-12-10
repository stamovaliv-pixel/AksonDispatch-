-- ПУЛЬС PATCH-43: серверный доступ роли security (наблюдатель СБРЦ)
-- к собственным уведомлениям, realtime-каналу уведомлений и Push-подписке.
-- Применять ПОСЛЕ 0033_security_observer_notifications.sql (PATCH-42).
-- Не меняет current_role(), доступ к заявкам, модулям или чужим данным.

begin;

-- 1. Чтение и отметка прочтения только собственных уведомлений.
-- Для действующих операционных ролей сохраняется прежнее условие current_role().
-- Для СБ добавляется узкое исключение по portal_role.
drop policy if exists "users read own notifications" on public.user_notifications;
create policy "users read own notifications"
  on public.user_notifications
  for select to authenticated
  using (
    user_id = (select auth.uid())
    and (
      public.current_role() is not null
      or public.current_portal_role() = 'security'
    )
  );

drop policy if exists "users mark own notifications read" on public.user_notifications;
create policy "users mark own notifications read"
  on public.user_notifications
  for update to authenticated
  using (
    user_id = (select auth.uid())
    and (
      public.current_role() is not null
      or public.current_portal_role() = 'security'
    )
  )
  with check (
    user_id = (select auth.uid())
    and (
      public.current_role() is not null
      or public.current_portal_role() = 'security'
    )
  );

-- 2. Realtime: наблюдатель может слушать только персональный topic.
-- Доступ к общему transport-calendar topic для security не открывается.
drop policy if exists "users receive own notification broadcasts" on realtime.messages;
create policy "users receive own notification broadcasts"
  on realtime.messages
  for select to authenticated
  using (
    extension = 'broadcast'
    and (
      public.current_role() is not null
      or public.current_portal_role() = 'security'
    )
    and realtime.topic() = 'user-notifications:' || (select auth.uid())::text
  );

-- 3. Разрешаем регистрировать Push только активным профилям.
-- Разрешённые прежние роли продолжают работать через current_role();
-- security добавлена отдельным исключением. Другие portal-only роли закрыты.
create or replace function public.register_push_subscription(
  p_endpoint text,
  p_p256dh text,
  p_auth text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_portal_role text;
  v_is_active boolean;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select p.portal_role, p.is_active
    into v_portal_role, v_is_active
    from public.profiles p
   where p.id = v_user_id;

  if not coalesce(v_is_active, false) then
    raise exception 'Active profile required' using errcode = '42501';
  end if;

  if public.current_role() is null and v_portal_role is distinct from 'security' then
    raise exception 'This portal role cannot subscribe to legacy dispatch notifications.' using errcode = '42501';
  end if;

  if length(coalesce(p_endpoint, '')) < 30
     or length(coalesce(p_endpoint, '')) > 4000
     or length(coalesce(p_p256dh, '')) < 20
     or length(coalesce(p_auth, '')) < 10 then
    raise exception 'Invalid push subscription';
  end if;

  -- Как и в исходной миграции 0012: endpoint браузера закрепляется
  -- за текущей вошедшей учётной записью; запись не содержит чужих данных.
  delete from public.push_subscriptions
   where endpoint = p_endpoint;

  insert into public.push_subscriptions(user_id, endpoint, p256dh, auth, updated_at)
  values (v_user_id, p_endpoint, p_p256dh, p_auth, now());
end;
$$;

revoke all on function public.register_push_subscription(text,text,text) from public, anon;
grant execute on function public.register_push_subscription(text,text,text) to authenticated;

commit;
