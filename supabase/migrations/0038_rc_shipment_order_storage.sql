-- 0038: persist the selected-day visual order separately from shipment records.
-- Apply after 0037_rc_shipment_daily_order_and_trip_numbers.sql.
-- Dragging a card stores only an ordered UUID list; rc_shipments is never modified.

begin;

create table if not exists public.rc_shipment_day_order (
  shipment_date date primary key,
  shipment_ids uuid[] not null,
  changed_by uuid references public.profiles(id) on delete set null,
  changed_at timestamptz not null default now(),
  constraint rc_shipment_day_order_ids_not_empty check (cardinality(shipment_ids) > 0)
);

comment on table public.rc_shipment_day_order is
  'Техническая последовательность UUID карточек рейсов выбранного дня. Не изменяет записи rc_shipments.';
comment on column public.rc_shipments.display_order is
  'Устаревшее поле PATCH 46/47. Порядок отображения хранится в public.rc_shipment_day_order.shipment_ids.';

alter table public.rc_shipment_day_order enable row level security;
drop policy if exists "rc shipment day order read" on public.rc_shipment_day_order;
create policy "rc shipment day order read" on public.rc_shipment_day_order
  for select to authenticated using (public.rc_shipment_can_access());

revoke all on table public.rc_shipment_day_order from public, anon, authenticated;
grant select on table public.rc_shipment_day_order to authenticated;

-- Preserve any visual order already written by an earlier PATCH 46/47 build.
-- The migration only reads rc_shipments and writes the new order table.
with legacy_rows as (
  select
    s.shipment_date,
    s.id as shipment_id,
    row_number() over (
      partition by s.shipment_date
      order by s.display_order, s.created_at, s.id
    )::integer as prior_position,
    s.updated_by as changed_by,
    coalesce(s.updated_at, now()) as changed_at
  from public.rc_shipments s
  where s.display_order is not null
    and s.return_source_active = true
    and s.moved_to_date is null
), legacy_days as (
  select
    shipment_date,
    array_agg(shipment_id order by prior_position) as shipment_ids,
    (array_agg(changed_by order by prior_position))[1] as changed_by,
    max(changed_at) as changed_at
  from legacy_rows
  group by shipment_date
)
insert into public.rc_shipment_day_order (
  shipment_date, shipment_ids, changed_by, changed_at
)
select shipment_date, shipment_ids, changed_by, changed_at
from legacy_days
on conflict (shipment_date) do nothing;

create or replace function public.reorder_rc_shipment_day(
  p_shipment_date date,
  p_shipment_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_expected_count integer;
  v_saved_count integer;
  v_requested_count integer;
  v_distinct_count integer;
begin
  if auth.uid() is null then
    raise exception 'Требуется авторизация.' using errcode = '42501';
  end if;
  if not public.rc_shipment_can_edit_dispatcher_fields() then
    raise exception 'Изменять порядок рейсов может только диспетчер или администратор РЦ.' using errcode = '42501';
  end if;
  if p_shipment_date is null or p_shipment_ids is null then
    raise exception 'Укажите дату и последовательность рейсов.' using errcode = '22023';
  end if;

  v_requested_count := cardinality(p_shipment_ids);
  select count(*)::integer
    into v_distinct_count
    from (
      select distinct requested_id
      from unnest(p_shipment_ids) as ids(requested_id)
    ) unique_ids;

  if v_requested_count = 0 or v_requested_count <> v_distinct_count then
    raise exception 'Список рейсов пуст или содержит повторяющиеся записи.' using errcode = '22023';
  end if;

  -- Serialize changes for one day; two dispatchers cannot overwrite each other's order.
  perform pg_advisory_xact_lock(hashtext('rc_shipment_day_order'), hashtext(p_shipment_date::text));

  select count(*)::integer
    into v_expected_count
    from public.rc_shipments s
   where s.shipment_date = p_shipment_date
     and s.return_source_active = true
     and s.moved_to_date is null;

  if v_expected_count <> v_requested_count then
    raise exception 'Список рейсов на выбранную дату изменился. Обновите данные и повторите перестановку.' using errcode = '40001';
  end if;

  if exists (
    select 1
      from unnest(p_shipment_ids) as requested(requested_id)
      left join public.rc_shipments s
        on s.id = requested.requested_id
       and s.shipment_date = p_shipment_date
       and s.return_source_active = true
       and s.moved_to_date is null
     where s.id is null
  ) then
    raise exception 'В последовательности есть рейс, который уже перенесён, удалён или относится к другой дате.' using errcode = '40001';
  end if;

  -- Store the ordered ID list in one separate day-level record.
  -- No UPDATE/DELETE/INSERT is executed against rc_shipments by this operation.
  insert into public.rc_shipment_day_order (
    shipment_date, shipment_ids, changed_by, changed_at
  ) values (
    p_shipment_date, p_shipment_ids, auth.uid(), now()
  )
  on conflict (shipment_date) do update
    set shipment_ids = excluded.shipment_ids,
        changed_by = excluded.changed_by,
        changed_at = excluded.changed_at;

  get diagnostics v_saved_count = row_count;
  if v_saved_count <> 1 then
    raise exception 'Не удалось сохранить порядок рейсов. Обновите страницу и повторите действие.' using errcode = '40001';
  end if;

  return jsonb_build_object('status', 'saved', 'updated', v_requested_count);
end;
$$;

revoke all on function public.reorder_rc_shipment_day(date, uuid[]) from public, anon;
grant execute on function public.reorder_rc_shipment_day(date, uuid[]) to authenticated;

notify pgrst, 'reload schema';

commit;
