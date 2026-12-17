-- ПУЛЬС: пропуска и контроль въезда/выезда машин арендатора Энергия.
begin;

alter table public.profiles drop constraint if exists profiles_portal_role_check;
alter table public.profiles add constraint profiles_portal_role_check
  check (portal_role in ('super_admin','admin','technician','utz','dispatcher','be','customer','security','energy'));

alter table public.portal_role_modules drop constraint if exists portal_role_modules_role_key_check;
alter table public.portal_role_modules add constraint portal_role_modules_role_key_check
  check (role_key in ('super_admin','admin','technician','utz','dispatcher','be','customer','security','energy'));
alter table public.portal_role_modules drop constraint if exists portal_role_modules_module_key_check;
alter table public.portal_role_modules add constraint portal_role_modules_module_key_check
  check (module_key in ('requests','dispatcher-journal','client-delivery','warehouse-logistics','rc-shipment','energy-vehicles'));

insert into public.portal_role_modules(role_key, module_key, is_enabled) values
  ('energy','energy-vehicles',true),
  ('security','energy-vehicles',true),
  ('admin','energy-vehicles',true),
  ('super_admin','energy-vehicles',true)
on conflict (role_key,module_key) do update set is_enabled=excluded.is_enabled, updated_at=now();

create table if not exists public.energy_vehicle_passes (
  id uuid primary key default gen_random_uuid(),
  plate_number text not null,
  plate_normalized text not null,
  status text not null default 'expected' check (status in ('expected','inside','denied','exited')),
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  entered_by uuid references public.profiles(id),
  entered_at timestamptz,
  exited_by uuid references public.profiles(id),
  exited_at timestamptz,
  updated_at timestamptz not null default now()
);

create index if not exists energy_vehicle_passes_status_created_idx
  on public.energy_vehicle_passes(status, created_at desc);
create index if not exists energy_vehicle_passes_plate_idx
  on public.energy_vehicle_passes(plate_normalized);
create unique index if not exists energy_vehicle_passes_one_active_plate_idx
  on public.energy_vehicle_passes(plate_normalized) where status in ('expected','inside');

create or replace function public.set_energy_vehicle_pass_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
drop trigger if exists energy_vehicle_passes_updated_at on public.energy_vehicle_passes;
create trigger energy_vehicle_passes_updated_at before update on public.energy_vehicle_passes
for each row execute function public.set_energy_vehicle_pass_updated_at();

alter table public.energy_vehicle_passes enable row level security;
grant select, insert, update on public.energy_vehicle_passes to authenticated;

drop policy if exists "energy company reads own vehicle passes" on public.energy_vehicle_passes;
create policy "energy company reads own vehicle passes" on public.energy_vehicle_passes
for select to authenticated using (public.current_portal_role() in ('energy','security','admin','super_admin'));

drop policy if exists "energy company registers vehicles" on public.energy_vehicle_passes;
create policy "energy company registers vehicles" on public.energy_vehicle_passes
for insert to authenticated
with check (
  public.current_portal_role() in ('energy','admin','super_admin')
  and created_by = auth.uid()
  and status = 'expected'
);

drop policy if exists "security manages vehicle entry and exit" on public.energy_vehicle_passes;
create policy "security manages vehicle entry and exit" on public.energy_vehicle_passes
for update to authenticated
using (public.current_portal_role() in ('security','admin','super_admin'))
with check (public.current_portal_role() in ('security','admin','super_admin'));

create or replace function public.current_role()
returns public.app_role
language sql stable security definer
set search_path = public, pg_temp
as $$
  select case
    when coalesce(p.portal_role, p.role::text) in ('technician','be','energy') then null::public.app_role
    when coalesce(p.portal_role, p.role::text) = 'super_admin' then 'admin'::public.app_role
    else p.role
  end
  from public.profiles p
  where p.id = auth.uid() and p.is_active = true
$$;
revoke all on function public.current_role() from public;
grant execute on function public.current_role() to authenticated;

commit;
