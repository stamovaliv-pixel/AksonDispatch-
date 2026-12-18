-- ПУЛЬС: постоянные пропуска ТК Энергия и отдельный журнал повторных посещений.
begin;

create table if not exists public.energy_vehicle_permanent_passes (
  id uuid primary key default gen_random_uuid(),
  plate_number text not null,
  plate_normalized text not null,
  is_active boolean not null default true,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deactivated_by uuid references public.profiles(id),
  deactivated_at timestamptz
);

create unique index if not exists energy_vehicle_permanent_passes_plate_uidx
  on public.energy_vehicle_permanent_passes(plate_normalized);
create index if not exists energy_vehicle_permanent_passes_active_idx
  on public.energy_vehicle_permanent_passes(is_active, created_at desc);

create table if not exists public.energy_vehicle_permanent_visits (
  id uuid primary key default gen_random_uuid(),
  permanent_pass_id uuid not null references public.energy_vehicle_permanent_passes(id),
  entered_by uuid not null references public.profiles(id),
  entered_at timestamptz not null default now(),
  exited_by uuid references public.profiles(id),
  exited_at timestamptz
);

create index if not exists energy_vehicle_permanent_visits_entered_idx
  on public.energy_vehicle_permanent_visits(entered_at desc);
create unique index if not exists energy_vehicle_permanent_visits_one_open_visit_idx
  on public.energy_vehicle_permanent_visits(permanent_pass_id)
  where exited_at is null;

create or replace function public.guard_energy_vehicle_permanent_pass()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if coalesce(public.current_portal_role(), '') not in ('energy', 'admin', 'super_admin') then
      raise exception 'Недостаточно прав для создания постоянного пропуска ТК Энергия.';
    end if;
    if new.created_by is distinct from auth.uid() then
      raise exception 'Постоянный пропуск должен быть создан текущим пользователем.';
    end if;
    new.is_active := true;
    new.updated_at := now();
    new.deactivated_at := null;
    new.deactivated_by := null;
    return new;
  end if;

  if new.id is distinct from old.id
     or new.plate_number is distinct from old.plate_number
     or new.plate_normalized is distinct from old.plate_normalized
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at then
    raise exception 'Госномер и данные создания постоянного пропуска изменять нельзя.';
  end if;

  if new.is_active is distinct from old.is_active then
    if coalesce(public.current_portal_role(), '') not in ('energy', 'admin', 'super_admin') then
      raise exception 'Недостаточно прав для изменения постоянного пропуска.';
    end if;
    if not new.is_active and exists (
      select 1 from public.energy_vehicle_permanent_visits v
      where v.permanent_pass_id = old.id and v.exited_at is null
    ) then
      raise exception 'Нельзя отключить постоянный пропуск, пока машина находится на территории.';
    end if;
    if new.is_active then
      new.deactivated_at := null;
      new.deactivated_by := null;
    else
      new.deactivated_at := now();
      new.deactivated_by := auth.uid();
    end if;
  else
    new.deactivated_at := old.deactivated_at;
    new.deactivated_by := old.deactivated_by;
  end if;

  new.updated_at := now();
  return new;
end;
$$;
revoke all on function public.guard_energy_vehicle_permanent_pass() from public;

drop trigger if exists energy_vehicle_permanent_pass_guard on public.energy_vehicle_permanent_passes;
create trigger energy_vehicle_permanent_pass_guard
before insert or update on public.energy_vehicle_permanent_passes
for each row execute function public.guard_energy_vehicle_permanent_pass();

create or replace function public.guard_energy_vehicle_permanent_visit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_active boolean;
begin
  if coalesce(public.current_portal_role(), '') not in ('security', 'admin', 'super_admin') then
    raise exception 'Только служба безопасности может фиксировать въезд и выезд по постоянному пропуску.';
  end if;

  if tg_op = 'INSERT' then
    select is_active into v_active
    from public.energy_vehicle_permanent_passes
    where id = new.permanent_pass_id;
    if not coalesce(v_active, false) then
      raise exception 'Постоянный пропуск отключён или не найден.';
    end if;
    new.entered_at := now();
    new.entered_by := auth.uid();
    new.exited_at := null;
    new.exited_by := null;
    return new;
  end if;

  if new.id is distinct from old.id
     or new.permanent_pass_id is distinct from old.permanent_pass_id
     or new.entered_at is distinct from old.entered_at
     or new.entered_by is distinct from old.entered_by then
    raise exception 'Данные въезда по постоянному пропуску изменять нельзя.';
  end if;
  if old.exited_at is not null or new.exited_at is null then
    raise exception 'Посещение уже закрыто или недопустимо изменяется.';
  end if;
  new.exited_at := now();
  new.exited_by := auth.uid();
  return new;
end;
$$;
revoke all on function public.guard_energy_vehicle_permanent_visit() from public;

drop trigger if exists energy_vehicle_permanent_visit_guard on public.energy_vehicle_permanent_visits;
create trigger energy_vehicle_permanent_visit_guard
before insert or update on public.energy_vehicle_permanent_visits
for each row execute function public.guard_energy_vehicle_permanent_visit();

alter table public.energy_vehicle_permanent_passes enable row level security;
alter table public.energy_vehicle_permanent_visits enable row level security;
grant select, insert, update on public.energy_vehicle_permanent_passes to authenticated;
grant select, insert, update on public.energy_vehicle_permanent_visits to authenticated;

drop policy if exists "energy permanent pass read" on public.energy_vehicle_permanent_passes;
create policy "energy permanent pass read" on public.energy_vehicle_permanent_passes
for select to authenticated
using (public.current_portal_role() in ('energy', 'security', 'admin', 'super_admin'));

drop policy if exists "energy permanent pass create" on public.energy_vehicle_permanent_passes;
create policy "energy permanent pass create" on public.energy_vehicle_permanent_passes
for insert to authenticated
with check (
  public.current_portal_role() in ('energy', 'admin', 'super_admin')
  and created_by = auth.uid()
  and is_active = true
);

drop policy if exists "energy permanent pass maintain" on public.energy_vehicle_permanent_passes;
create policy "energy permanent pass maintain" on public.energy_vehicle_permanent_passes
for update to authenticated
using (public.current_portal_role() in ('energy', 'admin', 'super_admin'))
with check (public.current_portal_role() in ('energy', 'admin', 'super_admin'));

drop policy if exists "energy permanent visits read" on public.energy_vehicle_permanent_visits;
create policy "energy permanent visits read" on public.energy_vehicle_permanent_visits
for select to authenticated
using (public.current_portal_role() in ('energy', 'security', 'admin', 'super_admin'));

drop policy if exists "security permanent visits create" on public.energy_vehicle_permanent_visits;
create policy "security permanent visits create" on public.energy_vehicle_permanent_visits
for insert to authenticated
with check (
  public.current_portal_role() in ('security', 'admin', 'super_admin')
  and entered_by = auth.uid()
  and exited_at is null
);

drop policy if exists "security permanent visits close" on public.energy_vehicle_permanent_visits;
create policy "security permanent visits close" on public.energy_vehicle_permanent_visits
for update to authenticated
using (public.current_portal_role() in ('security', 'admin', 'super_admin'))
with check (public.current_portal_role() in ('security', 'admin', 'super_admin'));

commit;
