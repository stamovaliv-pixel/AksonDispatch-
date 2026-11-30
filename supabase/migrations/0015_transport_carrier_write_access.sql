-- ПУЛЬС: ограничиваем добавление и редактирование справочника перевозчиков.
-- Оператор соответствует существующей portal_role = 'dispatcher'.
-- Просмотр справочника остаётся под действующим разрешением dispatcher-journal.

begin;

create or replace function public.can_manage_transport_carriers()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    public.current_portal_role() in ('dispatcher', 'admin', 'super_admin'),
    false
  );
$$;

revoke all on function public.can_manage_transport_carriers() from public;
grant execute on function public.can_manage_transport_carriers() to authenticated;

drop policy if exists "transport carriers insert" on public.transport_carriers;
create policy "transport carriers insert"
  on public.transport_carriers for insert to authenticated
  with check (public.can_manage_transport_carriers());

drop policy if exists "transport carriers update" on public.transport_carriers;
create policy "transport carriers update"
  on public.transport_carriers for update to authenticated
  using (public.can_manage_transport_carriers())
  with check (public.can_manage_transport_carriers());

commit;
