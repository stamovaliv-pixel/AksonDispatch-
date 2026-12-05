-- PULSE side of DockSlot integration.
begin;
alter table public.transport_requests
  add column if not exists rc_arrival_slot_date date,
  add column if not exists rc_arrival_slot_hour integer check (rc_arrival_slot_hour between 0 and 23),
  add column if not exists rc_arrival_slot_source text check (rc_arrival_slot_source in ('dockslot','puls_evening')),
  add column if not exists dockslot_booking_id uuid,
  add column if not exists dockslot_arrival_date date,
  add column if not exists dockslot_slot_hour integer,
  add column if not exists dockslot_sync_status text not null default 'not_required'
    check (dockslot_sync_status in ('not_required','pending','booked','error','cancelled')),
  add column if not exists dockslot_sync_error text,
  add column if not exists dockslot_synced_at timestamptz;

create unique index if not exists transport_requests_dockslot_booking_uidx
  on public.transport_requests(dockslot_booking_id)
  where dockslot_booking_id is not null;

create table if not exists public.dockslot_integration_events (
  id bigint generated always as identity primary key,
  request_id uuid references public.transport_requests(id) on delete set null,
  direction text not null check (direction in ('puls_to_dockslot','dockslot_to_puls')),
  event_type text not null,
  status text not null check (status in ('success','error','retry')),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists dockslot_integration_events_request_idx
  on public.dockslot_integration_events(request_id, created_at desc);
alter table public.dockslot_integration_events enable row level security;
revoke all on public.dockslot_integration_events from anon, authenticated;
grant select, insert on public.dockslot_integration_events to service_role;
commit;
