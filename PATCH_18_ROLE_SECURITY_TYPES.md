# PATCH 18 — исправление типов роли СБ

## Причина

Портальная роль `security` использовалась в типизированных картах `roleNames`, `roleModuleAccess`, `roleDescriptions` и в проверке `isPortalOnlyRole`, но общий тип `Role` не описывал её. При этом поле `profiles.role` относится к прежней операционной модели транспортных заявок и не должно принимать `security`.

## Исправление

- Добавлен `OperationalRole` для прежних ролей `customer`, `dispatcher`, `utz`, `admin`.
- `Role` теперь объединяет `OperationalRole` и `security`.
- `PortalRole` расширяет `Role` ролями `super_admin`, `technician`, `be`.
- `Profile.role` оставлен типом `OperationalRole`, а `Profile.portal_role` — `PortalRole`.
- Все типы ограничений заявок, инструкций и legacy-доступов в `App.tsx` переведены на `OperationalRole`.
- Удалён устаревший `tsconfig.tsbuildinfo`, чтобы чистая сборка не использовала сохранённый build cache.

## Совместимость

Изменение только TypeScript-типов. SQL-схема, роли в Supabase, RLS, Edge Functions, права доступа, бизнес-логика отгрузки, транспортных заявок и статистики не менялись.

## Проверки

- Проверка согласованности `Role`, `PortalRole`, `OperationalRole` и `Profile` отдельным запуском TypeScript: пройдена.
- Проверка целостности ZIP: пройдена.
- Полная `npm run build` не подтверждена: npm-зависимости в среде не удалось установить в пределах тайм-аута. Перед публикацией выполнить `npm install`, затем `npm run build` в локальной среде проекта.
