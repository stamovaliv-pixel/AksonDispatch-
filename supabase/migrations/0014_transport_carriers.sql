-- ПУЛЬС: справочник перевозчиков и связь с разбором проблемных рейсов.
-- Применять после 0013_transport_statistics_journal.sql.
-- Штраф в отчёте считается зафиксированным, если ответственная сторона = «Перевозчик»
-- и в событии включён флаг flag_20_percent.

begin;

create table if not exists public.transport_carriers (
  id uuid primary key default gen_random_uuid(),
  name varchar(180) not null check (length(btrim(name)) between 1 and 180),
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint transport_carriers_name_trimmed check (name = btrim(name))
);

create unique index if not exists transport_carriers_name_lower_uidx
  on public.transport_carriers (lower(name));

create index if not exists transport_carriers_name_idx
  on public.transport_carriers (name);

alter table public.transport_issue_events
  add column if not exists carrier_id uuid references public.transport_carriers(id) on delete set null;

create index if not exists transport_issue_events_carrier_date_idx
  on public.transport_issue_events (carrier_id, event_date desc)
  where carrier_id is not null;

-- Переносим уже использовавшиеся свободным текстом наименования в справочник.
insert into public.transport_carriers (name)
select distinct btrim(e.carrier)
from public.transport_issue_events e
where nullif(btrim(e.carrier), '') is not null
  and not exists (
    select 1
    from public.transport_carriers c
    where lower(c.name) = lower(btrim(e.carrier))
  );

-- Связываем исторические события с созданными записями справочника.
update public.transport_issue_events e
set carrier_id = c.id
from public.transport_carriers c
where e.carrier_id is null
  and nullif(btrim(e.carrier), '') is not null
  and lower(c.name) = lower(btrim(e.carrier));

-- Если перевозчика переименовали, исторические записи сохраняют связь по ID,
-- а текстовое legacy-поле синхронизируется для совместимости со старым интерфейсом.
create or replace function public.sync_transport_carrier_name_to_events()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.name is distinct from old.name then
    update public.transport_issue_events
       set carrier = new.name,
           updated_at = now()
     where carrier_id = new.id;
  end if;
  return new;
end;
$$;

revoke all on function public.sync_transport_carrier_name_to_events() from public;

drop trigger if exists transport_carriers_sync_name on public.transport_carriers;
create trigger transport_carriers_sync_name
  after update of name on public.transport_carriers
  for each row execute function public.sync_transport_carrier_name_to_events();

drop trigger if exists transport_carriers_set_updated_at on public.transport_carriers;
create trigger transport_carriers_set_updated_at
  before update on public.transport_carriers
  for each row execute function public.set_updated_at();

alter table public.transport_carriers enable row level security;

drop policy if exists "transport carriers read" on public.transport_carriers;
create policy "transport carriers read"
  on public.transport_carriers for select to authenticated
  using (public.has_portal_module_access('dispatcher-journal'));

drop policy if exists "transport carriers insert" on public.transport_carriers;
create policy "transport carriers insert"
  on public.transport_carriers for insert to authenticated
  with check (public.has_portal_module_access('dispatcher-journal'));

drop policy if exists "transport carriers update" on public.transport_carriers;
create policy "transport carriers update"
  on public.transport_carriers for update to authenticated
  using (public.has_portal_module_access('dispatcher-journal'))
  with check (public.has_portal_module_access('dispatcher-journal'));

grant select, insert, update on public.transport_carriers to authenticated;
grant select, insert, update on public.transport_issue_events to authenticated;

commit;
