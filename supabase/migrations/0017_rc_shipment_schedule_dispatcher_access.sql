begin;

-- Allow the operational Dispatcher position to edit weekly RC machine schedules.
-- The existing helper also grants access to the RC Manager, Admin and Super Admin,
-- while excluding Senior Shift and the Security observer.
create or replace function public.rc_shipment_can_manage_schedules()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(public.rc_shipment_can_edit_dispatcher_fields(), false);
$$;

-- The existing "rc shipment schedules write" RLS policy uses this helper.
-- No table grants or unrelated role permissions are changed.

commit;
