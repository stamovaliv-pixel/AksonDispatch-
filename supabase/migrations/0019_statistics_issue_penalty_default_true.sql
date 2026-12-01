-- ПУЛЬС: по умолчанию фиксировать 20% штраф в новых записях разбора проблемных рейсов.
-- Применять после 0018_rc_shipment_flags_and_carrier_fines_report.sql.
-- Существующие записи не изменяются: их ранее сохранённый признак остаётся без изменений.

begin;

alter table public.transport_issue_events
  alter column flag_20_percent set default true;

comment on column public.transport_issue_events.flag_20_percent is
  'Признак фиксации штрафа 20%; по умолчанию включён для новых записей.';

commit;
