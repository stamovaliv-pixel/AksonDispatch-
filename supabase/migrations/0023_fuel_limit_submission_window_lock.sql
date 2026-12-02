-- ПУЛЬС / Лимит ГСМ: окно ввода 20–25 числа, фиксация после согласования.
-- Применять после 0022_business_unit_customer_transport_access.sql.

begin;

-- С 20-го числа открывается расчёт следующего бюджетного месяца.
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
  if extract(day from v_now) >= 20 then
    return (v_month + interval '1 month')::date;
  end if;
  return v_month;
end;
$$;

create or replace function public.fuel_limit_submission_window_open()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select extract(day from timezone('Europe/Moscow', now())) between 20 and 25
$$;

create or replace function public.fuel_limit_can_edit_period(p_business_unit_id uuid, p_period_month date)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    public.fuel_limit_submission_window_open()
    and p_period_month = public.fuel_limit_active_period()
    and public.fuel_limit_can_manage_be(p_business_unit_id)
    and not exists (
      select 1 from public.fuel_limit_entries e
      where e.business_unit_id = p_business_unit_id and e.period_month = p_period_month
    )
    and not exists (
      select 1
      from public.fuel_limit_calculation_group_members gm
      join public.fuel_limit_calculation_group_members same_group
        on same_group.group_id = gm.group_id
      join public.fuel_limit_entries e
        on e.business_unit_id = same_group.business_unit_id and e.period_month = p_period_month
      where gm.business_unit_id = p_business_unit_id
    ),
    false
  )
$$;

revoke all on function public.fuel_limit_active_period() from public;
revoke all on function public.fuel_limit_submission_window_open() from public;
revoke all on function public.fuel_limit_can_edit_period(uuid,date) from public;
grant execute on function public.fuel_limit_active_period() to authenticated;
grant execute on function public.fuel_limit_submission_window_open() to authenticated;
grant execute on function public.fuel_limit_can_edit_period(uuid,date) to authenticated;

-- ФП редактируется только в период 20–25 и только пока лимит не согласован.
drop policy if exists fuel_fp_forecasts_insert_active on public.fuel_fp_forecasts;
create policy fuel_fp_forecasts_insert_active on public.fuel_fp_forecasts
for insert to authenticated with check (public.fuel_limit_can_edit_period(business_unit_id, period_month));
drop policy if exists fuel_fp_forecasts_update_active on public.fuel_fp_forecasts;
create policy fuel_fp_forecasts_update_active on public.fuel_fp_forecasts
for update to authenticated
using (public.fuel_limit_can_edit_period(business_unit_id, period_month))
with check (public.fuel_limit_can_edit_period(business_unit_id, period_month));

-- Реквизиты справочника нельзя менять вне окна или после согласования лимита.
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
  if not public.fuel_limit_can_edit_period(p_business_unit_id, p_period_month) then
    raise exception 'Справочник можно редактировать только с 20-го по 25-е число и до согласования лимита.' using errcode = '42501';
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

-- Сохранение лимита допускается один раз. Повторный вызов не обновляет запись.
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
  if not public.fuel_limit_submission_window_open() then
    raise exception 'Ввод данных доступен только с 20-го по 25-е число текущего месяца.' using errcode = '42501';
  end if;
  if p_period_month <> public.fuel_limit_active_period() then
    raise exception 'Можно согласовать только следующий бюджетный месяц.' using errcode = '42501';
  end if;

  select g.id, g.balance_source_business_unit_id
    into v_group_id, v_group_source
  from public.fuel_limit_calculation_group_members gm
  join public.fuel_limit_calculation_groups g on g.id = gm.group_id
  where gm.business_unit_id = p_business_unit_id
  limit 1;

  if v_group_id is not null then
    if exists (
      select 1
      from public.fuel_limit_calculation_group_members gm
      join public.fuel_limit_entries e on e.business_unit_id = gm.business_unit_id and e.period_month = p_period_month
      where gm.group_id = v_group_id
    ) then
      raise exception 'Лимит уже согласован для этой группы БЕ. Повторное редактирование закрыто.' using errcode = '23505';
    end if;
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
    if exists (select 1 from public.fuel_limit_entries e where e.business_unit_id = p_business_unit_id and e.period_month = p_period_month) then
      raise exception 'Лимит уже согласован. Повторное редактирование закрыто.' using errcode = '23505';
    end if;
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
      and gm.business_unit_id <> p_business_unit_id;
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

-- Дополнительная защита от изменения/удаления уже согласованной записи напрямую.
create or replace function public.fuel_limit_prevent_entry_mutation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  raise exception 'Согласованный лимит ГСМ зафиксирован. Изменение и удаление записи запрещено.' using errcode = '42501';
  return null;
end;
$$;
revoke all on function public.fuel_limit_prevent_entry_mutation() from public;
drop trigger if exists fuel_limit_entries_set_updated_at on public.fuel_limit_entries;
drop trigger if exists fuel_limit_entries_immutable on public.fuel_limit_entries;
create trigger fuel_limit_entries_immutable
before update or delete on public.fuel_limit_entries
for each row execute function public.fuel_limit_prevent_entry_mutation();

commit;
