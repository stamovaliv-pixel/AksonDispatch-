-- 0043: run automatic return-trip synchronization only for operational RC staff.
-- The RC shipment component is also embedded into KPP for the read-only security observer.
-- KPP viewing must not invoke a mutating synchronization RPC.

begin;

create or replace function public.rc_shipment_can_sync_return_shipments()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    public.current_portal_role() in ('admin', 'super_admin', 'dispatcher')
    and public.rc_shipment_can_access(),
    false
  )
$$;

revoke all on function public.rc_shipment_can_sync_return_shipments() from public;
grant execute on function public.rc_shipment_can_sync_return_shipments() to authenticated;

create or replace function public.sync_rc_return_shipments(
  p_from_date date,
  p_to_date date
)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_inserted integer := 0;
  v_updated integer := 0;
  v_deactivated integer := 0;
begin
  if p_from_date is null or p_to_date is null or p_to_date < p_from_date then
    raise exception 'Укажите корректный период синхронизации.' using errcode = '22007';
  end if;
  if p_to_date - p_from_date > 62 then
    raise exception 'За один раз можно синхронизировать не более 63 дней.' using errcode = '22023';
  end if;
  if not public.rc_shipment_can_sync_return_shipments() then
    raise exception 'Нет доступа к синхронизации возвратных рейсов.' using errcode = '42501';
  end if;

  perform set_config('app.rc_return_trip_sync', 'on', true);

  with eligible as (
    select
      r.id as request_id,
      r.request_no,
      r.transport_date,
      r.business_unit_id as customer_business_unit_id
    from public.transport_requests r
    join public.business_units customer_be
      on customer_be.id = r.business_unit_id
      and customer_be.kind = 'BE'
      and customer_be.is_active = true
    where r.transport_date between (p_from_date - 1) and (p_to_date - 1)
      and r.status <> 'cancelled'
      and (
        exists (
          select 1 from public.business_units rc
          where rc.id = r.to_unit_id and rc.kind = 'RC'
        )
        or (
          r.to_unit_id is null
          and nullif(btrim(coalesce(r.to_other_address, '')), '') is not null
          and exists (
            select 1 from public.business_units rc
            where rc.kind = 'RC'
              and nullif(btrim(coalesce(rc.address, '')), '') is not null
              and regexp_replace(lower(btrim(rc.address)), '\s+', ' ', 'g') =
                  regexp_replace(lower(btrim(r.to_other_address)), '\s+', ' ', 'g')
          )
        )
      )
  ), upserted as (
    insert into public.rc_shipments as current_shipment (
      shipment_date, business_unit_id, is_extra, is_return_trip, return_source_active,
      transport_request_id, return_request_no, return_transport_date
    )
    select
      e.transport_date + 1,
      e.customer_business_unit_id,
      false,
      true,
      true,
      e.request_id,
      e.request_no,
      e.transport_date
    from eligible e
    on conflict (transport_request_id) where transport_request_id is not null
    do update set
      shipment_date = excluded.shipment_date,
      business_unit_id = excluded.business_unit_id,
      is_return_trip = true,
      return_source_active = true,
      return_request_no = excluded.return_request_no,
      return_transport_date = excluded.return_transport_date,
      updated_by = auth.uid(),
      updated_at = now()
    where (
      current_shipment.shipment_date,
      current_shipment.business_unit_id,
      current_shipment.is_return_trip,
      current_shipment.return_source_active,
      current_shipment.return_request_no,
      current_shipment.return_transport_date
    ) is distinct from (
      excluded.shipment_date,
      excluded.business_unit_id,
      true,
      true,
      excluded.return_request_no,
      excluded.return_transport_date
    )
    returning (current_shipment.xmax = 0) as was_inserted
  )
  select
    count(*) filter (where was_inserted)::integer,
    count(*) filter (where not was_inserted)::integer
  into v_inserted, v_updated
  from upserted;

  update public.rc_shipments s
  set return_source_active = false,
      updated_by = auth.uid(),
      updated_at = now()
  where s.is_return_trip = true
    and s.transport_request_id is not null
    and s.return_source_active = true
    and (
      s.shipment_date between p_from_date and p_to_date
      or s.return_transport_date between (p_from_date - 1) and (p_to_date - 1)
    )
    and not exists (
      select 1
      from public.transport_requests r
      join public.business_units customer_be
        on customer_be.id = r.business_unit_id
        and customer_be.kind = 'BE'
        and customer_be.is_active = true
      where r.id = s.transport_request_id
        and r.transport_date between (p_from_date - 1) and (p_to_date - 1)
        and r.status <> 'cancelled'
        and (
          exists (
            select 1 from public.business_units rc
            where rc.id = r.to_unit_id and rc.kind = 'RC'
          )
          or (
            r.to_unit_id is null
            and nullif(btrim(coalesce(r.to_other_address, '')), '') is not null
            and exists (
              select 1 from public.business_units rc
              where rc.kind = 'RC'
                and nullif(btrim(coalesce(rc.address, '')), '') is not null
                and regexp_replace(lower(btrim(rc.address)), '\s+', ' ', 'g') =
                    regexp_replace(lower(btrim(r.to_other_address)), '\s+', ' ', 'g')
            )
          )
        )
    );
  get diagnostics v_deactivated = row_count;

  return jsonb_build_object(
    'inserted', v_inserted,
    'updated', v_updated,
    'deactivated', v_deactivated,
    'from_date', p_from_date,
    'to_date', p_to_date
  );
end;
$$;


revoke all on function public.sync_rc_return_shipments(date, date) from public;
grant execute on function public.sync_rc_return_shipments(date, date) to authenticated;

notify pgrst, 'reload schema';

commit;
