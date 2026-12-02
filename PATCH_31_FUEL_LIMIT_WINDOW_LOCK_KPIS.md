# PATCH 31 — Fuel Limit: 20–25 submission window, lock, month grid and YTD KPIs

## UI and workflow

- The submission window is open from the 20th through the 25th inclusive, using Moscow time.
- During that window the selected budget period is the following month. Before the window, the current budget month is shown; after the 25th, editing is closed.
- The month picker is now a 12-month calendar grid. Historical months remain view-only; periods beyond the active budget month are disabled and cannot be opened.
- Once a limit is saved, the card displays the green “Лимит согласован” status. Balance, FP, and reference-card fields for that period become read-only.
- FP is picked up from “Справочник”; if it is missing, it can be entered there during the 20–25 window before the limit is saved.
- Added year-to-date KPI cards: FP total for approved periods, agreed limits, savings/overrun against FP, and limit-to-FP percentage.
- Added the required reminder: “Важно! Пополнение топливной карты должно производиться в период с 01 по 20 числа текущего месяца.”

## Data refresh stability

- The old loading state replaced the whole month area with “Загружаем данные…” on every refresh. This caused the visible flicker/jump.
- Now only the first load uses a full loading placeholder. Subsequent refreshes preserve the displayed calendar and cards, with a small refresh indicator.
- Fuel data is loaded for the accessible period history; lookups use the composite business-unit + month key so different months cannot overwrite each other in memory.

## Database enforcement

- Added `fuel_limit_submission_window_open()` and updated `fuel_limit_active_period()` to use the 20th–25th rule.
- FP insert/update RLS is now restricted to the open window and to periods without an approved entry.
- The `fuel_limit_save_entry` RPC accepts data only during the window, saves once, and rejects any attempt to resave an approved period.
- Ivanovo/Vologda paired calculation is preserved and locks the pair together.
- The card directory RPC also rejects edits outside the window or after the period has been approved.
- Added a database trigger that blocks direct UPDATE/DELETE of approved limit entries.
- Historical entries are not rewritten by this migration.

## Deployment

Apply `supabase/migrations/0023_fuel_limit_submission_window_lock.sql` after `0022_business_unit_customer_transport_access.sql`.
Then publish the frontend.

## Verification

- TSX syntax transpilation: passed.
- Strict local type-check of `FuelLimitModule.tsx` and its local types/imports using temporary ambient stubs: passed.
- CSS brace balance: passed.
- SQL static checks: passed (balanced dollar-quoted function bodies, migration transaction closure, window predicate, and no entry upsert).
- Full `npm run build` was not verified: `npm install` exceeded the available preparation timeout and dependencies were not present in the source archive.
- SQL must still be applied and run against the target Supabase database before release.
