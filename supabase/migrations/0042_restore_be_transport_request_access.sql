-- ПУЛЬС: восстановление доступа роли БЕ к календарю и собственным транспортным заявкам.
-- Причина: migration 0039_energy_vehicle_passes.sql ошибочно включила роль 'be'
-- в список portal-only ролей и тем самым переопределила корректную логику
-- migration 0022_business_unit_customer_transport_access.sql.
-- Для БЕ возвращается операционная роль customer. Техник, СБ и Энергия
-- по-прежнему не получают доступ к legacy-контуру заявок.

begin;

create or replace function public.current_role()
returns public.app_role
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when coalesce(p.portal_role, p.role::text) in ('technician', 'security', 'energy')
      then null::public.app_role
    when coalesce(p.portal_role, p.role::text) = 'be'
      then 'customer'::public.app_role
    when coalesce(p.portal_role, p.role::text) = 'super_admin'
      then 'admin'::public.app_role
    else p.role
  end
  from public.profiles p
  where p.id = auth.uid()
    and p.is_active = true
$$;

revoke all on function public.current_role() from public;
grant execute on function public.current_role() to authenticated;

commit;
