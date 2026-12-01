-- ПУЛЬС: роль БЕ получает в транспортной логистике те же права, что и Заказчик.
-- Дополнительно сохраняется доступ к модулю «Бизнес единица» (warehouse-logistics).
-- Применять после миграции 0021_business_unit_fuel_limits.sql.

begin;

-- 1. Операционная роль БЕ для транспортного контура эквивалентна Заказчику.
--    Новые portal-only роли Техник и СБ остаются без доступа к старым заявкам.
create or replace function public.current_role()
returns public.app_role
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when coalesce(p.portal_role, p.role::text) in ('technician','security') then null::public.app_role
    when coalesce(p.portal_role, p.role::text) = 'be' then 'customer'::public.app_role
    when coalesce(p.portal_role, p.role::text) = 'super_admin' then 'admin'::public.app_role
    else p.role
  end
  from public.profiles p
  where p.id = auth.uid()
    and p.is_active = true
$$;

revoke all on function public.current_role() from public;
grant execute on function public.current_role() to authenticated;

-- 2. БЕ может быть владельцем собственной транспортной заявки так же, как Заказчик.
create or replace function public.guard_requester_portal_role()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text;
  v_active boolean;
begin
  select coalesce(p.portal_role, p.role::text), p.is_active
    into v_role, v_active
    from public.profiles p
   where p.id = new.requester_id;

  if v_role not in ('customer','be') or v_active is distinct from true then
    raise exception 'Владельцем транспортной заявки может быть только активный пользователь с ролью «Заказчик» или «БЕ».'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;

-- 3. Диспетчер и администратор могут создавать заявки от имени БЕ,
--    сохраняя её привязку к собственной бизнес-единице.
drop policy if exists "admin creates requests for customers" on public.transport_requests;
create policy "admin creates requests for customers"
  on public.transport_requests for insert to authenticated
  with check (
    public.is_admin()
    and exists (
      select 1 from public.profiles p
       where p.id = requester_id
         and (
           coalesce(p.portal_role, p.role::text) = 'be'
           or (p.role = 'customer' and coalesce(p.portal_role, p.role::text) = 'customer')
         )
         and p.is_active = true
         and p.business_unit_id is not distinct from transport_requests.business_unit_id
         and (
           p.business_unit_id is null
           or exists (
             select 1 from public.business_units bu
              where bu.id = p.business_unit_id and bu.kind = 'BE' and bu.is_active = true
           )
         )
    )
  );

drop policy if exists "dispatcher creates requests for customers" on public.transport_requests;
create policy "dispatcher creates requests for customers"
  on public.transport_requests for insert to authenticated
  with check (
    public.current_role() = 'dispatcher'
    and exists (
      select 1 from public.profiles p
       where p.id = requester_id
         and (
           coalesce(p.portal_role, p.role::text) = 'be'
           or (p.role = 'customer' and coalesce(p.portal_role, p.role::text) = 'customer')
         )
         and p.is_active = true
         and p.business_unit_id is not distinct from transport_requests.business_unit_id
         and (
           p.business_unit_id is null
           or exists (
             select 1 from public.business_units bu
              where bu.id = p.business_unit_id and bu.kind = 'BE' and bu.is_active = true
           )
         )
    )
  );

-- 4. Матричная доступность: БЕ использует заявки и свой модуль БЕ,
--    но не получает отдельный модуль клиентской доставки.
insert into public.portal_role_modules(role_key, module_key, is_enabled)
values
  ('be','requests',true),
  ('be','warehouse-logistics',true)
on conflict (role_key, module_key) do update
  set is_enabled = excluded.is_enabled,
      updated_at = now();

update public.portal_role_modules
   set is_enabled = false,
       updated_at = now()
 where role_key = 'be'
   and module_key = 'client-delivery';

commit;
