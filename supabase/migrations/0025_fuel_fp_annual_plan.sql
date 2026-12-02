-- ПУЛЬС / Лимит ГСМ: годовой план ФП по месяцам.
-- Применять после 0024_fuel_limit_admin_one_time_reopen.sql.
-- ФП хранится в существующей таблице fuel_fp_forecasts отдельной записью на БЕ и месяц.

begin;

-- БЕ и администраторы видят годовой план за текущий и следующий календарный год.
-- Лимиты и их снимки по-прежнему ограничиваются отдельными RLS-политиками.
drop policy if exists fuel_fp_forecasts_select_scoped on public.fuel_fp_forecasts;
create policy fuel_fp_forecasts_select_scoped on public.fuel_fp_forecasts
for select to authenticated using (
  period_month < make_date(
    extract(year from timezone('Europe/Moscow', now()))::integer + 2,
    1,
    1
  )
  and public.fuel_limit_can_view_be(business_unit_id)
);

-- Запись годового плана выполняется только через проверенную RPC-функцию.
-- Прямые INSERT/UPDATE закрыты, чтобы нельзя было обойти проверку принадлежности БЕ
-- или изменить ФП месяца, уже зафиксированного в согласованном лимите.
drop policy if exists fuel_fp_forecasts_insert_active on public.fuel_fp_forecasts;
drop policy if exists fuel_fp_forecasts_update_active on public.fuel_fp_forecasts;
revoke insert, update, delete on public.fuel_fp_forecasts from authenticated;
grant select on public.fuel_fp_forecasts to authenticated;

create or replace function public.fuel_limit_save_fp_year(
  p_business_unit_id uuid,
  p_year integer,
  p_month_values jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text := public.current_portal_role();
  v_current_year integer := extract(year from timezone('Europe/Moscow', now()))::integer;
  v_item jsonb;
  v_month integer;
  v_amount numeric(14,2);
  v_period date;
  v_saved_count integer := 0;
  v_months_seen integer[] := array[]::integer[];
begin
  if v_role is null or v_role not in ('be', 'admin', 'super_admin') then
    raise exception 'Недостаточно прав для изменения годового плана ФП.' using errcode = '42501';
  end if;
  if p_business_unit_id is null or not public.fuel_limit_can_manage_be(p_business_unit_id) then
    raise exception 'БЕ может изменять только собственный план ФП. Администратор может выбирать любую БЕ.' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.business_units
    where id = p_business_unit_id and kind = 'BE'
  ) then
    raise exception 'Указанная запись не является бизнес-единицей.' using errcode = '23514';
  end if;
  if p_year is null or p_year < v_current_year or p_year > v_current_year + 1 then
    raise exception 'Годовой план можно заполнять за текущий или следующий календарный год.' using errcode = '22023';
  end if;
  if p_month_values is null then
    raise exception 'Передайте список ФП хотя бы для одного месяца.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_month_values) <> 'array' then
    raise exception 'Годовой план ФП должен быть передан списком месяцев.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_month_values) = 0 or jsonb_array_length(p_month_values) > 12 then
    raise exception 'Передайте список ФП хотя бы для одного месяца (не более 12 значений).' using errcode = '22023';
  end if;

  for v_item in select value from jsonb_array_elements(p_month_values)
  loop
    begin
      v_month := (v_item ->> 'month')::integer;
      v_amount := (v_item ->> 'amount')::numeric(14,2);
    exception when others then
      raise exception 'Каждый месяц должен содержать корректные номер месяца и сумму ФП.' using errcode = '22023';
    end;

    if v_month is null or v_month < 1 or v_month > 12 then
      raise exception 'Номер месяца должен быть от 1 до 12.' using errcode = '22023';
    end if;
    if v_month = any(v_months_seen) then
      raise exception 'В годовом плане обнаружен повторяющийся месяц.' using errcode = '22023';
    end if;
    v_months_seen := array_append(v_months_seen, v_month);

    if v_amount is null or v_amount < 0 then
      raise exception 'Сумма ФП не может быть отрицательной.' using errcode = '22023';
    end if;

    v_period := make_date(p_year, v_month, 1);

    if exists (
      select 1 from public.fuel_limit_entries e
      where e.business_unit_id = p_business_unit_id
        and e.period_month = v_period
    ) then
      raise exception 'ФП за % уже зафиксирован в согласованном лимите. Измените только ещё не согласованные месяцы.',
        to_char(v_period, 'TMMonth YYYY') using errcode = '42501';
    end if;

    insert into public.fuel_fp_forecasts (
      business_unit_id, period_month, fp_amount, updated_by
    ) values (
      p_business_unit_id, v_period, v_amount, auth.uid()
    )
    on conflict (business_unit_id, period_month) do update set
      fp_amount = excluded.fp_amount,
      updated_by = auth.uid(),
      updated_at = now();

    v_saved_count := v_saved_count + 1;
  end loop;

  return jsonb_build_object(
    'business_unit_id', p_business_unit_id,
    'plan_year', p_year,
    'saved_count', v_saved_count
  );
end;
$$;

revoke all on function public.fuel_limit_save_fp_year(uuid, integer, jsonb) from public;
grant execute on function public.fuel_limit_save_fp_year(uuid, integer, jsonb) to authenticated;

commit;
