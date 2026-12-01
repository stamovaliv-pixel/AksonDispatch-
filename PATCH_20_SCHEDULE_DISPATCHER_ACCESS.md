# Patch 20 — Dispatcher can edit RC machine schedules

## Changes
- The Dispatcher position can edit and save weekly machine schedules.
- The RC Manager, Administrator and Super Administrator retain full access.
- Senior Shift and Security remain read-only for schedules.
- UI helper text updated to reflect the access rule.

## Database
Apply migration `0017_rc_shipment_schedule_dispatcher_access.sql` after migration 0016.
The existing schedule write RLS policy remains in place and calls the updated helper function.

## Scope
No shipment rows, reference data, request workflows, or other module permissions are changed.
