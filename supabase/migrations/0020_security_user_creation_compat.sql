-- ПУЛЬС: гарантированная поддержка роли СБ при создании учётных записей.
-- Применять после миграции 0019_statistics_issue_penalty_default_true.sql.
-- Операционная роль остаётся customer; security хранится в portal_role.

begin;

alter table public.profiles
  drop constraint if exists profiles_portal_role_check;
alter table public.profiles
  add constraint profiles_portal_role_check
  check (portal_role in (
    'super_admin','admin','technician','utz','dispatcher','be','customer','security'
  ));

alter table public.portal_role_modules
  drop constraint if exists portal_role_modules_role_key_check;
alter table public.portal_role_modules
  add constraint portal_role_modules_role_key_check
  check (role_key in (
    'super_admin','admin','technician','utz','dispatcher','be','customer','security'
  ));

insert into public.portal_role_modules(role_key, module_key, is_enabled)
values ('security', 'rc-shipment', true)
on conflict (role_key, module_key) do update
  set is_enabled = excluded.is_enabled,
      updated_at = now();

commit;
