-- ПУЛЬС: журнал статистики транспортной логистики и детализация проблемных рейсов.
-- Применять после миграции 0012_portal_roles_and_module_access.sql.
-- Ежедневная сводка хранит вводимые значения; проценты и проблемные рейсы считаются в интерфейсе.

begin;

create table if not exists public.transport_daily_statistics (
  id uuid primary key default gen_random_uuid(),
  stat_date date not null unique,
  total_flights integer not null default 0 check (total_flights >= 0),
  not_redeemed integer not null default 0 check (not_redeemed >= 0),
  disruptions integer not null default 0 check (disruptions >= 0),
  dropped integer not null default 0 check (dropped >= 0),
  dropped_closed integer not null default 0 check (dropped_closed >= 0),
  delays integer not null default 0 check (delays >= 0),
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint transport_daily_statistics_closed_lte_dropped check (dropped_closed <= dropped)
);

create index if not exists transport_daily_statistics_date_idx
  on public.transport_daily_statistics(stat_date desc);

drop trigger if exists transport_daily_statistics_set_updated_at on public.transport_daily_statistics;
create trigger transport_daily_statistics_set_updated_at
  before update on public.transport_daily_statistics
  for each row execute function public.set_updated_at();

create table if not exists public.transport_issue_events (
  id uuid primary key default gen_random_uuid(),
  event_date date not null,
  event_type text not null check (event_type in ('not_redeemed','disruption','dropped','delay')),
  trip_number varchar(80) not null,
  route text not null,
  responsible_party varchar(120) not null,
  carrier varchar(180),
  amount numeric(12,2) not null default 0 check (amount >= 0),
  amount_20_percent numeric(12,2) generated always as (round(amount * 0.20, 2)) stored,
  flag_20_percent boolean not null default false,
  comment text,
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists transport_issue_events_date_idx
  on public.transport_issue_events(event_date desc, created_at asc);
create index if not exists transport_issue_events_type_idx
  on public.transport_issue_events(event_type, event_date desc);

drop trigger if exists transport_issue_events_set_updated_at on public.transport_issue_events;
create trigger transport_issue_events_set_updated_at
  before update on public.transport_issue_events
  for each row execute function public.set_updated_at();

alter table public.transport_daily_statistics enable row level security;
alter table public.transport_issue_events enable row level security;

drop policy if exists "transport statistics journal access" on public.transport_daily_statistics;
create policy "transport statistics journal access"
  on public.transport_daily_statistics for all to authenticated
  using (public.has_portal_module_access('dispatcher-journal'))
  with check (public.has_portal_module_access('dispatcher-journal'));

drop policy if exists "transport issue events journal access" on public.transport_issue_events;
create policy "transport issue events journal access"
  on public.transport_issue_events for all to authenticated
  using (public.has_portal_module_access('dispatcher-journal'))
  with check (public.has_portal_module_access('dispatcher-journal'));

grant select, insert, update, delete on public.transport_daily_statistics to authenticated;
grant select, insert, update, delete on public.transport_issue_events to authenticated;

commit;
