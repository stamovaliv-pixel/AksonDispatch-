# PULS Patch 19 — Overview KPI cards

## Scope
Only the monthly KPI cards on the Overview page were changed.

## Changes
- Replaced the "В работе" card with "Новые".
- The "Новые" count includes only requests with status `created` for the current month.
- Clicking "Новые" applies the exact `created` status filter and opens the requests list.
- Added a red warning-triangle icon consistent with the existing icon treatment.
- Moved "Новые" to the first card.
- Moved "Всего заявок" to the last card.
- Preserved the order and behavior of the other KPI cards.
- Added a dark-theme style for the red icon background.

## Files changed
- `src/App.tsx`
- `src/style.css`

## Validation
- TypeScript/TSX transpilation syntax check: passed (0 diagnostics).
- Full `npm run build`: not confirmed; `npm install --no-audit --no-fund` timed out in the build environment before dependencies were installed.
- No database migrations or backend files were changed.
