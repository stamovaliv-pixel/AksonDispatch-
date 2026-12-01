-- ПУЛЬС / Модуль «Бизнес единица» / Лимит ГСМ.
-- Применять после миграции 0020_security_user_creation_compat.sql.
-- Активный бюджетный период: до 24-го числа — календарный месяц,
-- с 25-го числа — следующий месяц. История доступна только для чтения.

begin;

create or replace function public.fuel_limit_active_period()
returns date
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamp := timezone('Europe/Moscow', now());
  v_month date := date_trunc('month', timezone('Europe/Moscow', now()))::date;
begin
  if extract(day from v_now) >= 25 then
    return (v_month + interval '1 month')::date;
  end if;
  return v_month;
end;
$$;

create or replace function public.fuel_limit_current_be_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.business_unit_id
  from public.profiles p
  where p.id = auth.uid() and p.is_active = true
$$;

create or replace function public.fuel_limit_can_view_be(p_business_unit_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    public.current_portal_role() in ('admin','super_admin')
    or (public.current_portal_role() = 'be' and public.fuel_limit_current_be_id() = p_business_unit_id),
    false
  )
$$;

create or replace function public.fuel_limit_can_manage_be(p_business_unit_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    public.current_portal_role() in ('admin','super_admin')
    or (public.current_portal_role() = 'be' and public.fuel_limit_current_be_id() = p_business_unit_id),
    false
  )
$$;

revoke all on function public.fuel_limit_active_period() from public;
revoke all on function public.fuel_limit_current_be_id() from public;
revoke all on function public.fuel_limit_can_view_be(uuid) from public;
revoke all on function public.fuel_limit_can_manage_be(uuid) from public;
grant execute on function public.fuel_limit_active_period() to authenticated;
grant execute on function public.fuel_limit_current_be_id() to authenticated;
grant execute on function public.fuel_limit_can_view_be(uuid) to authenticated;
grant execute on function public.fuel_limit_can_manage_be(uuid) to authenticated;

create table if not exists public.fuel_card_directory (
  business_unit_id uuid primary key references public.business_units(id) on delete restrict,
  fuel_company varchar(180),
  fuel_card_number varchar(80),
  cabinet_url text,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fuel_card_directory_company_trimmed check (fuel_company is null or fuel_company = btrim(fuel_company)),
  constraint fuel_card_directory_card_trimmed check (fuel_card_number is null or fuel_card_number = btrim(fuel_card_number))
);

create table if not exists public.fuel_fp_forecasts (
  id uuid primary key default gen_random_uuid(),
  business_unit_id uuid not null references public.business_units(id) on delete restrict,
  period_month date not null check (date_trunc('month', period_month)::date = period_month),
  fp_amount numeric(14,2) not null check (fp_amount >= 0),
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fuel_fp_forecasts_be_period_unique unique (business_unit_id, period_month)
);

create table if not exists public.fuel_limit_entries (
  id uuid primary key default gen_random_uuid(),
  business_unit_id uuid not null references public.business_units(id) on delete restrict,
  period_month date not null check (date_trunc('month', period_month)::date = period_month),
  balance_amount numeric(14,2) check (balance_amount is null or balance_amount >= 0),
  fp_amount_snapshot numeric(14,2) not null check (fp_amount_snapshot >= 0),
  agreed_limit_amount numeric(14,2) not null check (agreed_limit_amount >= 0),
  fuel_company_snapshot varchar(180),
  fuel_card_number_snapshot varchar(80),
  cabinet_url_snapshot text,
  calculation_method varchar(40) not null default 'fp_minus_balance_ceil_1000',
  calculation_group_id uuid,
  saved_by uuid references public.profiles(id) on delete set null,
  saved_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fuel_limit_entries_be_period_unique unique (business_unit_id, period_month)
);

-- Вологда использует общий остаток Иваново и не хранит отдельный остаток.
alter table public.fuel_limit_entries alter column balance_amount drop not null;

create table if not exists public.fuel_limit_calculation_groups (
  id uuid primary key default gen_random_uuid(),
  group_code varchar(80) not null unique,
  group_name varchar(180) not null,
  balance_source_business_unit_id uuid not null references public.business_units(id) on delete restrict,
  split_method varchar(20) not null default 'equal' check (split_method = 'equal'),
  created_at timestamptz not null default now()
);

create table if not exists public.fuel_limit_calculation_group_members (
  group_id uuid not null references public.fuel_limit_calculation_groups(id) on delete cascade,
  business_unit_id uuid not null references public.business_units(id) on delete restrict,
  primary key (group_id, business_unit_id),
  unique (business_unit_id)
);

alter table public.fuel_limit_entries drop constraint if exists fuel_limit_entries_calculation_group_fk;
alter table public.fuel_limit_entries add constraint fuel_limit_entries_calculation_group_fk
  foreign key (calculation_group_id) references public.fuel_limit_calculation_groups(id) on delete set null;

create index if not exists fuel_fp_forecasts_period_idx on public.fuel_fp_forecasts(period_month, business_unit_id);
create index if not exists fuel_limit_entries_period_idx on public.fuel_limit_entries(period_month, business_unit_id);

-- Таблицы содержат только БЕ. Проверка выполняется и при вставке справочника, и при создании плана.
create or replace function public.fuel_limit_assert_business_unit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not exists (
    select 1 from public.business_units bu
    where bu.id = new.business_unit_id and bu.kind = 'BE'
  ) then
    raise exception 'Лимит ГСМ можно вести только для бизнес-единицы.' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists fuel_card_directory_assert_be on public.fuel_card_directory;
create trigger fuel_card_directory_assert_be before insert or update of business_unit_id
on public.fuel_card_directory for each row execute function public.fuel_limit_assert_business_unit();
drop trigger if exists fuel_fp_forecasts_assert_be on public.fuel_fp_forecasts;
create trigger fuel_fp_forecasts_assert_be before insert or update of business_unit_id
on public.fuel_fp_forecasts for each row execute function public.fuel_limit_assert_business_unit();
drop trigger if exists fuel_limit_entries_assert_be on public.fuel_limit_entries;
create trigger fuel_limit_entries_assert_be before insert or update of business_unit_id
on public.fuel_limit_entries for each row execute function public.fuel_limit_assert_business_unit();

drop trigger if exists fuel_card_directory_set_updated_at on public.fuel_card_directory;
create trigger fuel_card_directory_set_updated_at before update on public.fuel_card_directory
for each row execute function public.set_updated_at();
drop trigger if exists fuel_fp_forecasts_set_updated_at on public.fuel_fp_forecasts;
create trigger fuel_fp_forecasts_set_updated_at before update on public.fuel_fp_forecasts
for each row execute function public.set_updated_at();
drop trigger if exists fuel_limit_entries_set_updated_at on public.fuel_limit_entries;
create trigger fuel_limit_entries_set_updated_at before update on public.fuel_limit_entries
for each row execute function public.set_updated_at();

-- Не позволяем подставить чужого автора при сохранении месячного ФП.
create or replace function public.fuel_limit_set_forecast_actor()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  new.updated_by := auth.uid();
  return new;
end;
$$;
drop trigger if exists fuel_fp_forecasts_set_actor on public.fuel_fp_forecasts;
create trigger fuel_fp_forecasts_set_actor before insert or update on public.fuel_fp_forecasts
for each row execute function public.fuel_limit_set_forecast_actor();
revoke all on function public.fuel_limit_set_forecast_actor() from public;

alter table public.fuel_card_directory enable row level security;
alter table public.fuel_fp_forecasts enable row level security;
alter table public.fuel_limit_entries enable row level security;
alter table public.fuel_limit_calculation_groups enable row level security;
alter table public.fuel_limit_calculation_group_members enable row level security;
revoke all on public.fuel_limit_calculation_groups, public.fuel_limit_calculation_group_members from anon, authenticated;

-- Справочник карты: БЕ работает только со своей записью, администратор — со всеми.
drop policy if exists fuel_card_directory_select_scoped on public.fuel_card_directory;
create policy fuel_card_directory_select_scoped on public.fuel_card_directory
for select to authenticated using (public.fuel_limit_can_view_be(business_unit_id));
drop policy if exists fuel_card_directory_insert_scoped on public.fuel_card_directory;
create policy fuel_card_directory_insert_scoped on public.fuel_card_directory
for insert to authenticated with check (public.fuel_limit_can_manage_be(business_unit_id));
drop policy if exists fuel_card_directory_update_scoped on public.fuel_card_directory;
create policy fuel_card_directory_update_scoped on public.fuel_card_directory
for update to authenticated using (public.fuel_limit_can_manage_be(business_unit_id))
with check (public.fuel_limit_can_manage_be(business_unit_id));

-- ФП: прошлые месяцы можно читать, редактировать разрешено только активный бюджетный период.
drop policy if exists fuel_fp_forecasts_select_scoped on public.fuel_fp_forecasts;
create policy fuel_fp_forecasts_select_scoped on public.fuel_fp_forecasts
for select to authenticated using (
  period_month <= public.fuel_limit_active_period()
  and public.fuel_limit_can_view_be(business_unit_id)
);
drop policy if exists fuel_fp_forecasts_insert_active on public.fuel_fp_forecasts;
create policy fuel_fp_forecasts_insert_active on public.fuel_fp_forecasts
for insert to authenticated with check (
  period_month = public.fuel_limit_active_period()
  and public.fuel_limit_can_manage_be(business_unit_id)
);
drop policy if exists fuel_fp_forecasts_update_active on public.fuel_fp_forecasts;
create policy fuel_fp_forecasts_update_active on public.fuel_fp_forecasts
for update to authenticated using (
  period_month = public.fuel_limit_active_period()
  and public.fuel_limit_can_manage_be(business_unit_id)
) with check (
  period_month = public.fuel_limit_active_period()
  and public.fuel_limit_can_manage_be(business_unit_id)
);

-- Лимиты: прямые INSERT/UPDATE запрещены; сохранение выполняется RPC с серверным расчётом.
drop policy if exists fuel_limit_entries_select_scoped on public.fuel_limit_entries;
create policy fuel_limit_entries_select_scoped on public.fuel_limit_entries
for select to authenticated using (
  period_month <= public.fuel_limit_active_period()
  and public.fuel_limit_can_view_be(business_unit_id)
);
drop policy if exists business_unit_be_reads_own_fuel_unit on public.business_units;
create policy business_unit_be_reads_own_fuel_unit on public.business_units
for select to authenticated using (
  public.current_portal_role() = 'be'
  and id = public.fuel_limit_current_be_id()
);

grant select on public.fuel_card_directory, public.fuel_fp_forecasts, public.fuel_limit_entries to authenticated;
grant insert, update on public.fuel_card_directory, public.fuel_fp_forecasts to authenticated;
revoke insert, update, delete on public.fuel_limit_entries from authenticated;

-- Справочные реквизиты карты сохраняются только в активном бюджетном периоде.
-- Исторические строки лимита содержат собственные снимки реквизитов.
create or replace function public.fuel_limit_save_card_directory(
  p_business_unit_id uuid,
  p_period_month date,
  p_fuel_company text,
  p_fuel_card_number text,
  p_cabinet_url text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text := public.current_portal_role();
  v_own_be uuid := public.fuel_limit_current_be_id();
  v_row public.fuel_card_directory%rowtype;
begin
  if v_role is null or v_role not in ('be','admin','super_admin') then
    raise exception 'Недостаточно прав для редактирования справочника ГСМ.' using errcode = '42501';
  end if;
  if v_role = 'be' and (v_own_be is null or p_business_unit_id <> v_own_be) then
    raise exception 'БЕ может изменять только собственный справочник.' using errcode = '42501';
  end if;
  if p_period_month is null or p_period_month <> date_trunc('month', p_period_month)::date then
    raise exception 'Период должен быть указан первым числом месяца.' using errcode = '22007';
  end if;
  if p_period_month <> public.fuel_limit_active_period() then
    raise exception 'Справочник предыдущего периода доступен только для просмотра.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.business_units where id = p_business_unit_id and kind = 'BE') then
    raise exception 'Указанная запись не является бизнес-единицей.' using errcode = '23514';
  end if;
  if p_fuel_company is null or length(btrim(p_fuel_company)) < 2 then
    raise exception 'Укажите наименование топливной компании.' using errcode = '22023';
  end if;
  if p_cabinet_url is not null and length(btrim(p_cabinet_url)) > 0 and btrim(p_cabinet_url) !~* '^https?://' then
    raise exception 'Ссылка на личный кабинет должна начинаться с http:// или https://.' using errcode = '22023';
  end if;

  insert into public.fuel_card_directory (business_unit_id, fuel_company, fuel_card_number, cabinet_url, updated_by)
  values (p_business_unit_id, btrim(p_fuel_company), nullif(btrim(coalesce(p_fuel_card_number,'')), ''), nullif(btrim(coalesce(p_cabinet_url,'')), ''), auth.uid())
  on conflict (business_unit_id) do update set
    fuel_company = excluded.fuel_company,
    fuel_card_number = excluded.fuel_card_number,
    cabinet_url = excluded.cabinet_url,
    updated_by = excluded.updated_by,
    updated_at = now()
  returning * into v_row;

  return jsonb_build_object(
    'business_unit_id', v_row.business_unit_id,
    'fuel_company', v_row.fuel_company,
    'fuel_card_number', v_row.fuel_card_number,
    'cabinet_url', v_row.cabinet_url,
    'updated_at', v_row.updated_at
  );
end;
$$;
revoke all on function public.fuel_limit_save_card_directory(uuid,date,text,text,text) from public;
grant execute on function public.fuel_limit_save_card_directory(uuid,date,text,text,text) to authenticated;
revoke insert, update, delete on public.fuel_card_directory from authenticated;

-- Сохранение остатка и расчёт лимита на стороне БД.
-- Для Иваново/Вологды общий остаток вводится только по Иваново; оба лимита создаются автоматически.
create or replace function public.fuel_limit_save_entry(
  p_business_unit_id uuid,
  p_period_month date,
  p_balance_amount numeric
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text := public.current_portal_role();
  v_own_be uuid := public.fuel_limit_current_be_id();
  v_fp numeric(14,2);
  v_company varchar(180);
  v_card varchar(80);
  v_url text;
  v_group_id uuid;
  v_group_source uuid;
  v_group_count integer;
  v_group_fp numeric;
  v_group_forecast_count integer;
  v_source_balance numeric;
  v_effective_balance numeric(14,2);
  v_limit numeric(14,2);
  v_method varchar(40) := 'fp_minus_balance_ceil_1000';
  v_entry public.fuel_limit_entries%rowtype;
begin
  if v_role is null or v_role not in ('be','admin','super_admin') then
    raise exception 'Недостаточно прав для работы с лимитом ГСМ.' using errcode = '42501';
  end if;
  if p_business_unit_id is null or not exists (
    select 1 from public.business_units where id = p_business_unit_id and kind = 'BE'
  ) then
    raise exception 'Указанная запись не является бизнес-единицей.' using errcode = '23514';
  end if;
  if v_role = 'be' and (v_own_be is null or p_business_unit_id <> v_own_be) then
    raise exception 'БЕ может изменять только собственные значения.' using errcode = '42501';
  end if;
  if p_period_month is null or p_period_month <> date_trunc('month', p_period_month)::date then
    raise exception 'Период должен быть указан первым числом месяца.' using errcode = '22007';
  end if;
  if p_period_month <> public.fuel_limit_active_period() then
    raise exception 'Сохранять можно только активный бюджетный период. Прошлые месяцы доступны для просмотра.' using errcode = '42501';
  end if;

  select g.id, g.balance_source_business_unit_id
    into v_group_id, v_group_source
  from public.fuel_limit_calculation_group_members gm
  join public.fuel_limit_calculation_groups g on g.id = gm.group_id
  where gm.business_unit_id = p_business_unit_id
  limit 1;

  if v_group_id is not null then
    if p_business_unit_id <> v_group_source then
      raise exception 'Лимит этой БЕ рассчитывается автоматически по общему остатку Иваново.' using errcode = '42501';
    end if;
    if p_balance_amount is null or p_balance_amount < 0 then
      raise exception 'Укажите корректный общий остаток на топливной карте Иваново.' using errcode = '22023';
    end if;
    v_source_balance := p_balance_amount;
    v_effective_balance := p_balance_amount;

    select count(*), sum(f.fp_amount), count(f.fp_amount)
      into v_group_count, v_group_fp, v_group_forecast_count
    from public.fuel_limit_calculation_group_members gm
    left join public.fuel_fp_forecasts f
      on f.business_unit_id = gm.business_unit_id and f.period_month = p_period_month
    where gm.group_id = v_group_id;
    if v_group_count < 2 or v_group_fp is null or v_group_forecast_count <> v_group_count then
      raise exception 'Для группового расчёта заполните ФП всех бизнес-единиц группы.' using errcode = '23502';
    end if;

    v_limit := greatest(0, ceil(((v_group_fp - v_source_balance) / v_group_count) / 1000) * 1000);
    v_method := 'shared_equal_split';
  else
    if p_balance_amount is null or p_balance_amount < 0 then
      raise exception 'Остаток должен быть числом не меньше нуля.' using errcode = '22023';
    end if;
    v_effective_balance := p_balance_amount;
    select f.fp_amount into v_fp
    from public.fuel_fp_forecasts f
    where f.business_unit_id = p_business_unit_id and f.period_month = p_period_month;
    if v_fp is null then
      raise exception 'Сначала заполните бюджет по ФП в разделе «Справочник».' using errcode = '23502';
    end if;
    v_limit := greatest(0, ceil((v_fp - p_balance_amount) / 1000) * 1000);
  end if;

  if v_fp is null then
    select f.fp_amount into v_fp
    from public.fuel_fp_forecasts f
    where f.business_unit_id = p_business_unit_id and f.period_month = p_period_month;
  end if;
  if v_fp is null then
    raise exception 'Сначала заполните бюджет по ФП в разделе «Справочник».' using errcode = '23502';
  end if;

  select d.fuel_company, d.fuel_card_number, d.cabinet_url
    into v_company, v_card, v_url
  from public.fuel_card_directory d
  where d.business_unit_id = p_business_unit_id;

  insert into public.fuel_limit_entries (
    business_unit_id, period_month, balance_amount, fp_amount_snapshot, agreed_limit_amount,
    fuel_company_snapshot, fuel_card_number_snapshot, cabinet_url_snapshot,
    calculation_method, calculation_group_id, saved_by, saved_at
  ) values (
    p_business_unit_id, p_period_month, v_effective_balance, v_fp, v_limit,
    v_company, v_card, v_url, v_method, v_group_id, auth.uid(), now()
  )
  on conflict (business_unit_id, period_month) do update set
    balance_amount = excluded.balance_amount,
    fp_amount_snapshot = excluded.fp_amount_snapshot,
    agreed_limit_amount = excluded.agreed_limit_amount,
    fuel_company_snapshot = excluded.fuel_company_snapshot,
    fuel_card_number_snapshot = excluded.fuel_card_number_snapshot,
    cabinet_url_snapshot = excluded.cabinet_url_snapshot,
    calculation_method = excluded.calculation_method,
    calculation_group_id = excluded.calculation_group_id,
    saved_by = excluded.saved_by,
    saved_at = now()
  returning * into v_entry;

  if v_group_id is not null then
    -- При вводе Иваново сразу формируем парный результат Вологды;
    -- сама Вологда не получает доступ к остатку Иваново.
    insert into public.fuel_limit_entries (
      business_unit_id, period_month, balance_amount, fp_amount_snapshot, agreed_limit_amount,
      fuel_company_snapshot, fuel_card_number_snapshot, cabinet_url_snapshot,
      calculation_method, calculation_group_id, saved_by, saved_at
    )
    select gm.business_unit_id, p_period_month, null, f.fp_amount, v_limit,
           d.fuel_company, d.fuel_card_number, d.cabinet_url,
           'shared_equal_split', v_group_id, auth.uid(), now()
    from public.fuel_limit_calculation_group_members gm
    join public.fuel_fp_forecasts f
      on f.business_unit_id = gm.business_unit_id and f.period_month = p_period_month
    left join public.fuel_card_directory d on d.business_unit_id = gm.business_unit_id
    where gm.group_id = v_group_id
      and gm.business_unit_id <> p_business_unit_id
    on conflict (business_unit_id, period_month) do update set
      balance_amount = null,
      fp_amount_snapshot = excluded.fp_amount_snapshot,
      agreed_limit_amount = excluded.agreed_limit_amount,
      fuel_company_snapshot = excluded.fuel_company_snapshot,
      fuel_card_number_snapshot = excluded.fuel_card_number_snapshot,
      cabinet_url_snapshot = excluded.cabinet_url_snapshot,
      calculation_method = excluded.calculation_method,
      calculation_group_id = excluded.calculation_group_id,
      saved_by = excluded.saved_by,
      saved_at = now();
  end if;

  return jsonb_build_object(
    'id', v_entry.id,
    'business_unit_id', v_entry.business_unit_id,
    'period_month', v_entry.period_month,
    'balance_amount', v_entry.balance_amount,
    'fp_amount', v_entry.fp_amount_snapshot,
    'agreed_limit_amount', v_entry.agreed_limit_amount,
    'calculation_method', v_entry.calculation_method,
    'saved_at', v_entry.saved_at
  );
end;
$$;
revoke all on function public.fuel_limit_save_entry(uuid,date,numeric) from public;
grant execute on function public.fuel_limit_save_entry(uuid,date,numeric) to authenticated;

-- Инициализируем справочные реквизиты из переданного Excel, если названия БЕ совпадают.
insert into public.fuel_card_directory (business_unit_id, fuel_company, fuel_card_number, cabinet_url)
select bu.id, src.fuel_company, src.fuel_card_number, src.cabinet_url
from (values
  ('Кострома','Газпромнефть','7005830014372551','https://lk.opti-24.com/login/'),
  ('Ярославль Громова','Мик Лизинг','7013420001114362','http://lk.tatneft.ru/solar-portal/authLogin'),
  ('Ярославль Фрунзе','Топаз','7825670001329596','http://109.188.140.79:9000/'),
  ('Рыбинск','Газпромнефть','7005830016809741','https://lk.opti-24.com/'),
  ('Иваново','Газпромнефть','7005850014327316','https://lk.opti-24.com/'),
  ('Вологда','Газпромнефть','7005830014326342','https://lk.opti-24.com/'),
  ('Нижний Новгород','Газпромнефть','7824861010056579470','https://my.licard.com/ru/login'),
  ('Дзержинск','Газпромнефть','7005830014302699','https://lk.opti-24.com/login/'),
  ('Калуга Московская','Вездеход','3005694048','https://www.petrolplus.ru/'),
  ('Калуга Болдина','Вездеход','3005694047','https://www.petrolplus.ru/'),
  ('Тамбов','Лукойл','7824861090007755742','https://my.licard.com/ru/197872807'),
  ('Смоленск','Вездеход','3005689940','https://online.petrolplus.ru/'),
  ('Владимир','Лукойл','7824861010058640247','https://auto.lukoil.ru/ru/zapravsiavigodoy/PersonalAccount'),
  ('Череповец','Лукойл','7824861010058699300','https://my.licard.com/ru/login')
) as src(be_name, fuel_company, fuel_card_number, cabinet_url)
join public.business_units bu
  on bu.kind = 'BE' and lower(btrim(bu.name)) = lower(btrim(src.be_name))
on conflict (business_unit_id) do nothing;

-- В исходном Excel Иваново и Вологда имеют общий ФП с равным распределением;
-- баланс для группы берётся из строки Иваново. Настраиваем это как правило данных.
do $$
declare
  v_ivanovo uuid;
  v_vologda uuid;
  v_group uuid;
begin
  select id into v_ivanovo from public.business_units
   where kind = 'BE' and lower(btrim(name)) like 'иваново%' limit 1;
  select id into v_vologda from public.business_units
   where kind = 'BE' and lower(btrim(name)) like 'вологда%' limit 1;
  if v_ivanovo is not null and v_vologda is not null then
    insert into public.fuel_limit_calculation_groups(group_code, group_name, balance_source_business_unit_id, split_method)
    values ('ivanovo-vologda', 'Иваново + Вологда · общий ФП 50/50', v_ivanovo, 'equal')
    on conflict (group_code) do update set
      group_name = excluded.group_name,
      balance_source_business_unit_id = excluded.balance_source_business_unit_id
    returning id into v_group;
    if v_group is null then
      select id into v_group from public.fuel_limit_calculation_groups where group_code = 'ivanovo-vologda';
    end if;
    insert into public.fuel_limit_calculation_group_members(group_id, business_unit_id)
    values (v_group, v_ivanovo), (v_group, v_vologda)
    on conflict (business_unit_id) do update set group_id = excluded.group_id;
  end if;
end $$;

-- Исторические значения октября и ноября 2026 года импортируются из приложенного Excel.
-- ON CONFLICT DO NOTHING: существующие данные в базе никогда не перезаписываются.
with source(be_name, period_month, balance_amount, fp_amount, agreed_limit_amount) as (
  values
    ('Кострома', date '2026-10-01', 9702::numeric, 16000::numeric, 7000::numeric),
    ('Кострома', date '2026-11-01', 5781::numeric, 16000::numeric, 11000::numeric),
    ('Ярославль Громова', date '2026-10-01', 22570::numeric, 55000::numeric, 33000::numeric),
    ('Ярославль Громова', date '2026-11-01', 7931::numeric, 55000::numeric, 48000::numeric),
    ('Ярославль Фрунзе', date '2026-10-01', 10000::numeric, 10000::numeric, 0::numeric),
    ('Ярославль Фрунзе', date '2026-11-01', 5000::numeric, 10000::numeric, 5000::numeric),
    ('Рыбинск', date '2026-10-01', 2962::numeric, 32000::numeric, 30000::numeric),
    ('Рыбинск', date '2026-11-01', 8899::numeric, 32000::numeric, 24000::numeric),
    ('Иваново', date '2026-10-01', 45::numeric, 66000::numeric, 66000::numeric),
    ('Иваново', date '2026-11-01', 161186::numeric, 66000::numeric, 0::numeric),
    ('Вологда', date '2026-10-01', null::numeric, 66000::numeric, 66000::numeric),
    ('Вологда', date '2026-11-01', null::numeric, 66000::numeric, 0::numeric),
    ('Владимир', date '2026-10-01', 800::numeric, 33000::numeric, 33000::numeric),
    ('Владимир', date '2026-11-01', 0::numeric, 33000::numeric, 33000::numeric),
    ('Череповец', date '2026-10-01', 7000::numeric, 20000::numeric, 13000::numeric),
    ('Череповец', date '2026-11-01', 3500::numeric, 20000::numeric, 17000::numeric)
), matched as (
  select bu.id as business_unit_id, s.*
  from source s
  join public.business_units bu
    on bu.kind = 'BE' and lower(btrim(bu.name)) = lower(btrim(s.be_name))
)
insert into public.fuel_fp_forecasts(business_unit_id, period_month, fp_amount, updated_by)
select business_unit_id, period_month, fp_amount, null
from matched
on conflict (business_unit_id, period_month) do nothing;

with source(be_name, period_month, balance_amount, fp_amount, agreed_limit_amount) as (
  values
    ('Кострома', date '2026-10-01', 9702::numeric, 16000::numeric, 7000::numeric),
    ('Кострома', date '2026-11-01', 5781::numeric, 16000::numeric, 11000::numeric),
    ('Ярославль Громова', date '2026-10-01', 22570::numeric, 55000::numeric, 33000::numeric),
    ('Ярославль Громова', date '2026-11-01', 7931::numeric, 55000::numeric, 48000::numeric),
    ('Ярославль Фрунзе', date '2026-10-01', 10000::numeric, 10000::numeric, 0::numeric),
    ('Ярославль Фрунзе', date '2026-11-01', 5000::numeric, 10000::numeric, 5000::numeric),
    ('Рыбинск', date '2026-10-01', 2962::numeric, 32000::numeric, 30000::numeric),
    ('Рыбинск', date '2026-11-01', 8899::numeric, 32000::numeric, 24000::numeric),
    ('Иваново', date '2026-10-01', 45::numeric, 66000::numeric, 66000::numeric),
    ('Иваново', date '2026-11-01', 161186::numeric, 66000::numeric, 0::numeric),
    ('Вологда', date '2026-10-01', null::numeric, 66000::numeric, 66000::numeric),
    ('Вологда', date '2026-11-01', null::numeric, 66000::numeric, 0::numeric),
    ('Владимир', date '2026-10-01', 800::numeric, 33000::numeric, 33000::numeric),
    ('Владимир', date '2026-11-01', 0::numeric, 33000::numeric, 33000::numeric),
    ('Череповец', date '2026-10-01', 7000::numeric, 20000::numeric, 13000::numeric),
    ('Череповец', date '2026-11-01', 3500::numeric, 20000::numeric, 17000::numeric)
), matched as (
  select bu.id as business_unit_id, s.*, d.fuel_company, d.fuel_card_number, d.cabinet_url,
         case when s.be_name in ('Иваново','Вологда') then 'shared_equal_split' else 'fp_minus_balance_ceil_1000' end as calc_method,
         case when s.be_name in ('Иваново','Вологда') then (select id from public.fuel_limit_calculation_groups where group_code='ivanovo-vologda') else null end as calc_group
  from source s
  join public.business_units bu
    on bu.kind = 'BE' and lower(btrim(bu.name)) = lower(btrim(s.be_name))
  left join public.fuel_card_directory d on d.business_unit_id = bu.id
)
insert into public.fuel_limit_entries(
  business_unit_id, period_month, balance_amount, fp_amount_snapshot, agreed_limit_amount,
  fuel_company_snapshot, fuel_card_number_snapshot, cabinet_url_snapshot,
  calculation_method, calculation_group_id, saved_by, saved_at
)
select business_unit_id, period_month, balance_amount, fp_amount, agreed_limit_amount,
       fuel_company, fuel_card_number, cabinet_url, calc_method, calc_group, null,
       (((period_month - interval '1 month')::date + 24)::timestamp at time zone 'Europe/Moscow')
from matched
on conflict (business_unit_id, period_month) do nothing;

commit;
