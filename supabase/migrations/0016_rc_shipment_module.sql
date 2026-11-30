-- ПУЛЬС: модуль «Распределительный центр» / «Отгрузка».
-- Применять после миграции 0015_transport_carrier_write_access.sql.
-- Поле ИМ не создаётся. Итоги O и R рассчитываются PostgreSQL автоматически.

begin;

-- 1) Отдельная роль СБ — наблюдатель, без операционных прав транспортной логистики.
alter table public.profiles drop constraint if exists profiles_portal_role_check;
alter table public.profiles add constraint profiles_portal_role_check
  check (portal_role in ('super_admin','admin','technician','utz','dispatcher','be','customer','security'));

alter table public.portal_role_modules drop constraint if exists portal_role_modules_role_key_check;
alter table public.portal_role_modules add constraint portal_role_modules_role_key_check
  check (role_key in ('super_admin','admin','technician','utz','dispatcher','be','customer','security'));

insert into public.portal_role_modules(role_key, module_key, is_enabled)
values ('security','rc-shipment',true)
on conflict (role_key,module_key) do update set is_enabled = excluded.is_enabled, updated_at = now();

-- СБ — portal-only роль: не должна получать legacy-доступ к заявкам.
create or replace function public.current_role()
returns public.app_role
language sql stable security definer
set search_path = public, pg_temp
as $$
  select case
    when coalesce(p.portal_role, p.role::text) in ('technician','be','security') then null::public.app_role
    when coalesce(p.portal_role, p.role::text) = 'super_admin' then 'admin'::public.app_role
    else p.role
  end
  from public.profiles p
  where p.id = auth.uid() and p.is_active = true
$$;
revoke all on function public.current_role() from public;
grant execute on function public.current_role() to authenticated;

-- 2) Проверки доступа. У диспетчера, старшего смены и руководителя РЦ одна
-- системная роль dispatcher; точные права определяются position_title.
create or replace function public.rc_shipment_can_access()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.has_portal_module_access('rc-shipment'), false)
$$;

create or replace function public.rc_shipment_can_manage_all()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    public.current_portal_role() in ('admin','super_admin')
    or exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.is_active = true
        and coalesce(p.portal_role,p.role::text) = 'dispatcher'
        and p.position_title = 'Руководитель РЦ'
    ), false
  )
$$;

create or replace function public.rc_shipment_can_edit_dispatcher_fields()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.rc_shipment_can_manage_all() or exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.is_active = true
      and coalesce(p.portal_role,p.role::text) = 'dispatcher'
      and coalesce(p.position_title,'Диспетчер') = 'Диспетчер'
  ), false)
$$;

create or replace function public.rc_shipment_can_edit_shift_fields()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.rc_shipment_can_manage_all() or exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.is_active = true
      and coalesce(p.portal_role,p.role::text) = 'dispatcher'
      and p.position_title = 'Старший смены РЦ'
  ), false)
$$;

create or replace function public.rc_shipment_can_create()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.rc_shipment_can_manage_all() or public.rc_shipment_can_edit_dispatcher_fields(), false)
$$;

create or replace function public.rc_shipment_can_manage_references()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    public.rc_shipment_can_manage_all()
    or public.rc_shipment_can_edit_shift_fields()
    or public.rc_shipment_can_edit_dispatcher_fields(), false
  )
$$;

create or replace function public.rc_shipment_can_manage_schedules()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.rc_shipment_can_manage_all()
$$;

revoke all on function public.rc_shipment_can_access() from public;
revoke all on function public.rc_shipment_can_manage_all() from public;
revoke all on function public.rc_shipment_can_edit_dispatcher_fields() from public;
revoke all on function public.rc_shipment_can_edit_shift_fields() from public;
revoke all on function public.rc_shipment_can_create() from public;
revoke all on function public.rc_shipment_can_manage_references() from public;
revoke all on function public.rc_shipment_can_manage_schedules() from public;
grant execute on function public.rc_shipment_can_access() to authenticated;
grant execute on function public.rc_shipment_can_manage_all() to authenticated;
grant execute on function public.rc_shipment_can_edit_dispatcher_fields() to authenticated;
grant execute on function public.rc_shipment_can_edit_shift_fields() to authenticated;
grant execute on function public.rc_shipment_can_create() to authenticated;
grant execute on function public.rc_shipment_can_manage_references() to authenticated;
grant execute on function public.rc_shipment_can_manage_schedules() to authenticated;

-- 3) Справочники модуля.
create table if not exists public.rc_shipment_loaders (
  id uuid primary key default gen_random_uuid(),
  full_name varchar(180) not null check (length(btrim(full_name)) between 2 and 180),
  is_active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint rc_shipment_loaders_name_trimmed check (full_name = btrim(full_name))
);
create unique index if not exists rc_shipment_loaders_name_lower_uidx on public.rc_shipment_loaders(lower(full_name));

create table if not exists public.rc_shipment_vehicles (
  id uuid primary key default gen_random_uuid(),
  vehicle_number varchar(40) not null check (length(btrim(vehicle_number)) between 2 and 40),
  phone varchar(40),
  is_active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint rc_shipment_vehicles_number_trimmed check (vehicle_number = btrim(vehicle_number))
);
create unique index if not exists rc_shipment_vehicles_number_lower_uidx on public.rc_shipment_vehicles(lower(vehicle_number));

create table if not exists public.rc_shipment_gates (
  id uuid primary key default gen_random_uuid(),
  gate_name varchar(40) not null check (length(btrim(gate_name)) between 1 and 40),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint rc_shipment_gates_name_trimmed check (gate_name = btrim(gate_name))
);
create unique index if not exists rc_shipment_gates_name_lower_uidx on public.rc_shipment_gates(lower(gate_name));

-- 4) Еженедельный график машин по бизнес-единицам.
-- weekday: 1=понедельник ... 7=воскресенье (ISO-8601).
create table if not exists public.rc_shipment_schedules (
  id uuid primary key default gen_random_uuid(),
  business_unit_id uuid not null references public.business_units(id) on delete restrict,
  weekday smallint not null check (weekday between 1 and 7),
  machine_count integer not null default 0 check (machine_count between 0 and 300),
  planned_time varchar(80),
  is_active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_unit_id, weekday)
);
create index if not exists rc_shipment_schedules_weekday_idx on public.rc_shipment_schedules(weekday, business_unit_id) where is_active;

-- 5) Операционные рейсы. Поле ИМ исключено намеренно.
-- A=БЕ, B=условие/плановое время, C=номер рейса, D=время приезда, E=ворота,
-- F=начало загрузки, G=окончание загрузки, H=убытие, J=грузчик,
-- K=номер АМ, L=номер телефона, M=КДКЗ, N=ИМ сток, O=итого 1,
-- P=КДК, Q=автополнение/перемещение, R=итого 2.
create table if not exists public.rc_shipments (
  id uuid primary key default gen_random_uuid(),
  shipment_date date not null,
  business_unit_id uuid not null references public.business_units(id) on delete restrict,
  schedule_id uuid references public.rc_shipment_schedules(id) on delete restrict,
  scheduled_sequence integer,
  is_extra boolean not null default false,
  plan_time varchar(80),
  trip_number varchar(80),
  arrival_time time,
  gate varchar(40),
  loading_start time,
  loading_end time,
  departure_time time,
  loader_id uuid references public.rc_shipment_loaders(id) on delete set null,
  vehicle_number varchar(40),
  phone varchar(40),
  kdkz integer check (kdkz is null or kdkz >= 0),
  im_stock integer check (im_stock is null or im_stock >= 0),
  total_kdkz_stock integer generated always as (coalesce(kdkz,0) + coalesce(im_stock,0)) stored,
  kdk integer check (kdk is null or kdk >= 0),
  auto_fill_move integer check (auto_fill_move is null or auto_fill_move >= 0),
  total_quantity integer generated always as (coalesce(kdkz,0) + coalesce(im_stock,0) + coalesce(kdk,0) + coalesce(auto_fill_move,0)) stored,
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint rc_shipments_schedule_sequence_pair check ((schedule_id is null) = (scheduled_sequence is null)),
  constraint rc_shipments_sequence_positive check (scheduled_sequence is null or scheduled_sequence > 0)
);
create index if not exists rc_shipments_date_idx on public.rc_shipments(shipment_date, business_unit_id);
create index if not exists rc_shipments_schedule_idx on public.rc_shipments(schedule_id) where schedule_id is not null;
create unique index if not exists rc_shipments_schedule_sequence_uidx
  on public.rc_shipments(shipment_date, schedule_id, scheduled_sequence)
  where schedule_id is not null;

-- 6) Журнал изменений строк отгрузки.
create table if not exists public.rc_shipment_audit (
  id bigint generated always as identity primary key,
  shipment_id uuid not null references public.rc_shipments(id) on delete cascade,
  actor_id uuid references public.profiles(id) on delete set null,
  action text not null check (action in ('insert','update')),
  changed_fields jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists rc_shipment_audit_shipment_idx on public.rc_shipment_audit(shipment_id, created_at desc);

-- 7) В справочник и рейсы допускаются только активные бизнес-единицы типа BE.
-- Для существующего рейса сохранённую БЕ можно оставить даже после её деактивации.
create or replace function public.guard_rc_shipment_business_unit()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if tg_table_name = 'rc_shipment_schedules' then
    if not exists (
      select 1 from public.business_units bu
      where bu.id = new.business_unit_id and bu.kind = 'BE' and bu.is_active = true
    ) then
      raise exception 'В график можно добавить только активную бизнес-единицу.' using errcode = '23514';
    end if;
  elsif tg_op = 'INSERT' then
    if not exists (
      select 1 from public.business_units bu
      where bu.id = new.business_unit_id and bu.kind = 'BE' and bu.is_active = true
    ) then
      raise exception 'Для нового рейса выберите активную бизнес-единицу.' using errcode = '23514';
    end if;
  elsif new.business_unit_id is distinct from old.business_unit_id then
    if not exists (
      select 1 from public.business_units bu
      where bu.id = new.business_unit_id and bu.kind = 'BE' and bu.is_active = true
    ) then
      raise exception 'Для нового рейса выберите активную бизнес-единицу.' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_rc_shipment_business_unit() from public;

drop trigger if exists rc_shipment_schedules_guard_be on public.rc_shipment_schedules;
create trigger rc_shipment_schedules_guard_be
  before insert or update of business_unit_id on public.rc_shipment_schedules
  for each row execute function public.guard_rc_shipment_business_unit();

drop trigger if exists rc_shipments_guard_be on public.rc_shipments;
create trigger rc_shipments_guard_be
  before insert or update of business_unit_id on public.rc_shipments
  for each row execute function public.guard_rc_shipment_business_unit();

-- 7) Проверка разрешённых колонок на сервере. Даже прямой REST-запрос не может
-- изменить поля другой должностной группы.
create or replace function public.guard_rc_shipment_write()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_all boolean := public.rc_shipment_can_manage_all();
  v_dispatcher boolean := public.rc_shipment_can_edit_dispatcher_fields();
  v_shift boolean := public.rc_shipment_can_edit_shift_fields();
begin
  if tg_op = 'INSERT' then
    if not public.rc_shipment_can_create() then
      raise exception 'Недостаточно прав для добавления рейса отгрузки.' using errcode = '42501';
    end if;
    if not v_all then
      -- Диспетчер создаёт только плановую строку из графика или отдельный рейс «Доп».
      -- Поля старшего смены при создании всегда пустые.
      if new.loading_start is not null or new.loading_end is not null or new.departure_time is not null
        or new.loader_id is not null or new.kdkz is not null or new.im_stock is not null
        or new.kdk is not null or new.auto_fill_move is not null then
        raise exception 'Диспетчер не может заполнять поля старшего смены.' using errcode = '42501';
      end if;
      if new.is_extra then
        if new.schedule_id is not null or new.scheduled_sequence is not null then
          raise exception 'Дополнительный рейс не может менять базовый график.' using errcode = '42501';
        end if;
      else
        if new.schedule_id is null or new.scheduled_sequence is null or not exists (
          select 1 from public.rc_shipment_schedules s
          where s.id = new.schedule_id
            and s.business_unit_id = new.business_unit_id
            and s.weekday = extract(isodow from new.shipment_date)::integer
            and s.is_active = true
            and new.scheduled_sequence between 1 and s.machine_count
        ) then
          raise exception 'Плановый рейс должен быть создан по действующему графику БЕ.' using errcode = '42501';
        end if;
      end if;
    end if;
    new.created_by := auth.uid();
    new.created_at := now();
    new.updated_by := auth.uid();
    new.updated_at := now();
    return new;
  end if;

  if not public.rc_shipment_can_access() then
    raise exception 'Нет доступа к модулю отгрузки.' using errcode = '42501';
  end if;

  if v_all then
    new.updated_by := auth.uid();
    new.updated_at := now();
    return new;
  end if;

  if v_dispatcher then
    if (to_jsonb(new) - array['business_unit_id','plan_time','trip_number','arrival_time','gate','vehicle_number','phone','updated_by','updated_at','total_kdkz_stock','total_quantity'])
       is distinct from
       (to_jsonb(old) - array['business_unit_id','plan_time','trip_number','arrival_time','gate','vehicle_number','phone','updated_by','updated_at','total_kdkz_stock','total_quantity']) then
      raise exception 'Диспетчеру доступны только поля A, B, C, D, E, K и L.' using errcode = '42501';
    end if;
  elsif v_shift then
    if (to_jsonb(new) - array['loading_start','loading_end','departure_time','loader_id','kdkz','im_stock','kdk','auto_fill_move','updated_by','updated_at','total_kdkz_stock','total_quantity'])
       is distinct from
       (to_jsonb(old) - array['loading_start','loading_end','departure_time','loader_id','kdkz','im_stock','kdk','auto_fill_move','updated_by','updated_at','total_kdkz_stock','total_quantity']) then
      raise exception 'Старшему смены доступны только поля F, G, H, J, M, N, P и Q.' using errcode = '42501';
    end if;
  else
    raise exception 'Роль доступна только для просмотра.' using errcode = '42501';
  end if;

  new.updated_by := auth.uid();
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function public.guard_rc_shipment_write() from public;

drop trigger if exists rc_shipments_guard_write on public.rc_shipments;
create trigger rc_shipments_guard_write
  before insert or update on public.rc_shipments
  for each row execute function public.guard_rc_shipment_write();

create or replace function public.audit_rc_shipment_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_changed jsonb;
begin
  if tg_op = 'INSERT' then
    insert into public.rc_shipment_audit(shipment_id,actor_id,action,changed_fields)
    values(new.id,auth.uid(),'insert',jsonb_build_object('new',to_jsonb(new)));
    return new;
  end if;
  select coalesce(jsonb_object_agg(k, jsonb_build_object('old', old_row.value, 'new', new_row.value)), '{}'::jsonb)
    into v_changed
  from jsonb_each(to_jsonb(old)) old_row
  join jsonb_each(to_jsonb(new)) new_row using (key)
  cross join lateral (select old_row.key as k) keys
  where old_row.value is distinct from new_row.value
    and old_row.key not in ('updated_at','updated_by');
  if v_changed <> '{}'::jsonb then
    insert into public.rc_shipment_audit(shipment_id,actor_id,action,changed_fields)
    values(new.id,auth.uid(),'update',v_changed);
  end if;
  return new;
end;
$$;
revoke all on function public.audit_rc_shipment_change() from public;
drop trigger if exists rc_shipments_audit_change on public.rc_shipments;
create trigger rc_shipments_audit_change after insert or update on public.rc_shipments
  for each row execute function public.audit_rc_shipment_change();

-- 8) Генерация плановых строк из графика по БЕ / дням недели.
create or replace function public.generate_rc_shipment_plan(p_shipment_date date)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_inserted integer := 0;
  v_weekday integer;
begin
  if p_shipment_date is null then raise exception 'Укажите дату отгрузки.' using errcode = '22004'; end if;
  if not public.rc_shipment_can_create() then raise exception 'Недостаточно прав для формирования плана отгрузки.' using errcode = '42501'; end if;
  v_weekday := extract(isodow from p_shipment_date)::integer;

  insert into public.rc_shipments(shipment_date,business_unit_id,schedule_id,scheduled_sequence,is_extra,plan_time)
  select p_shipment_date, s.business_unit_id, s.id, seq.n, false, s.planned_time
  from public.rc_shipment_schedules s
  cross join lateral generate_series(1, s.machine_count) as seq(n)
  join public.business_units bu on bu.id = s.business_unit_id and bu.kind = 'BE' and bu.is_active = true
  where s.weekday = v_weekday and s.is_active = true and s.machine_count > 0
  on conflict do nothing;
  get diagnostics v_inserted = row_count;
  return jsonb_build_object('inserted',v_inserted,'shipment_date',p_shipment_date,'weekday',v_weekday);
end;
$$;
revoke all on function public.generate_rc_shipment_plan(date) from public;
grant execute on function public.generate_rc_shipment_plan(date) to authenticated;

-- 9) updated_at triggers for reference entities.
drop trigger if exists rc_shipment_loaders_updated_at on public.rc_shipment_loaders;
create trigger rc_shipment_loaders_updated_at before update on public.rc_shipment_loaders
  for each row execute function public.set_updated_at();
drop trigger if exists rc_shipment_vehicles_updated_at on public.rc_shipment_vehicles;
create trigger rc_shipment_vehicles_updated_at before update on public.rc_shipment_vehicles
  for each row execute function public.set_updated_at();
drop trigger if exists rc_shipment_gates_updated_at on public.rc_shipment_gates;
create trigger rc_shipment_gates_updated_at before update on public.rc_shipment_gates
  for each row execute function public.set_updated_at();
drop trigger if exists rc_shipment_schedules_updated_at on public.rc_shipment_schedules;
create trigger rc_shipment_schedules_updated_at before update on public.rc_shipment_schedules
  for each row execute function public.set_updated_at();

-- 10) RLS.
alter table public.rc_shipment_loaders enable row level security;
alter table public.rc_shipment_vehicles enable row level security;
alter table public.rc_shipment_gates enable row level security;
alter table public.rc_shipment_schedules enable row level security;
alter table public.rc_shipments enable row level security;
alter table public.rc_shipment_audit enable row level security;

create policy "rc shipment loaders read" on public.rc_shipment_loaders
  for select to authenticated using (public.rc_shipment_can_access());
create policy "rc shipment loaders write" on public.rc_shipment_loaders
  for all to authenticated using (public.rc_shipment_can_manage_references())
  with check (public.rc_shipment_can_manage_references());

create policy "rc shipment vehicles read" on public.rc_shipment_vehicles
  for select to authenticated using (public.rc_shipment_can_access());
create policy "rc shipment vehicles write" on public.rc_shipment_vehicles
  for all to authenticated using (public.rc_shipment_can_manage_references())
  with check (public.rc_shipment_can_manage_references());

create policy "rc shipment gates read" on public.rc_shipment_gates
  for select to authenticated using (public.rc_shipment_can_access());
create policy "rc shipment gates write" on public.rc_shipment_gates
  for all to authenticated using (public.rc_shipment_can_manage_references())
  with check (public.rc_shipment_can_manage_references());

create policy "rc shipment schedules read" on public.rc_shipment_schedules
  for select to authenticated using (public.rc_shipment_can_access());
create policy "rc shipment schedules write" on public.rc_shipment_schedules
  for all to authenticated using (public.rc_shipment_can_manage_schedules())
  with check (public.rc_shipment_can_manage_schedules());

create policy "rc shipment rows read" on public.rc_shipments
  for select to authenticated using (public.rc_shipment_can_access());
create policy "rc shipment rows insert" on public.rc_shipments
  for insert to authenticated with check (public.rc_shipment_can_create());
create policy "rc shipment rows update" on public.rc_shipments
  for update to authenticated using (public.rc_shipment_can_access())
  with check (public.rc_shipment_can_access());

create policy "rc shipment audit read" on public.rc_shipment_audit
  for select to authenticated using (public.rc_shipment_can_manage_all() or public.rc_shipment_can_edit_shift_fields());

-- No DELETE policy on shipments/audit: operational records are retained.
grant select, insert, update on public.rc_shipment_loaders to authenticated;
grant select, insert, update on public.rc_shipment_vehicles to authenticated;
grant select, insert, update on public.rc_shipment_gates to authenticated;
grant select, insert, update on public.rc_shipment_schedules to authenticated;
grant select, insert, update on public.rc_shipments to authenticated;
grant select on public.rc_shipment_audit to authenticated;
grant usage, select on sequence public.rc_shipment_audit_id_seq to authenticated;

commit;
