# Patch 32 — Fuel budget period and one-time admin unlock

## Correct budget-month mapping

The editable window belongs to the **target budget month**, not the month in which the user enters the data:

- Budget **December 2026** is filled on **20–25 November 2026**.
- Budget **January 2027** is filled on **20–25 December 2026**.
- Starting on the 20th, the active budget period advances to the next calendar month.
- The window closes after the 25th. If it was missed, an administrator can issue a one-time grant for that BE/month.

The selected month is automatically advanced when the budget period rolls over while the page remains open. The page also refreshes the Moscow date each minute so the 20–25 window closes on the 26th without requiring a manual reload.

## One-time administrator editing

Migration `0024_fuel_limit_admin_one_time_reopen.sql` (already included in this project) implements the server-side grant. It is scoped to one business unit and one budget month. A grant is valid for up to seven days and permits one successful save. The save consumes the grant atomically, after which the card is locked again. The grant also permits a one-time correction of an already agreed entry.

For the Ivanovo/Vologda shared calculation group, the grant must be issued for Ivanovo (the shared balance source); Vologda is recalculated automatically.

The grant only unlocks the month card (balance + FP in one save). It does not unlock the general fuel-card directory.

## UI changes in this patch

- Explicit month-window explanation is shown in the month calendar and selected-period card.
- The selected target month opens automatically when the 20th arrives, including year rollover (e.g. December 2026 -> January 2027).
- Moscow date is refreshed in the background, so the input window is recalculated when it closes on the 26th even if the tab stays open.
- When a previously agreed card is reopened, the initial FP value comes from the saved entry snapshot, not a possibly newer reference value.
- The References page no longer presents a misleading separate FP-save button during an active one-time grant; the grant must be used from the month limit card in one save.

## Database

No new migration was added in this patch. The one-time grant is implemented by migration `0024_fuel_limit_admin_one_time_reopen.sql`. If it has not yet been applied to Supabase, apply it after `0023_fuel_limit_submission_window_lock.sql` before deploying this front end. If it has already been applied, do not run it again.

## Scope

Only `src/FuelLimitModule.tsx` changed in this patch. Other modules, styles, tables, and business logic were not changed.

## Validation

- TypeScript TSX parser: passed.
- TypeScript JSX transpilation syntax check: passed.
- CSS brace balance: passed (no CSS changes).
- Full Vite build was not run in this environment because project dependencies are not installed.
- Migration `0024` was statically reviewed but was not executed against the user's Supabase instance.
