-- ПУЛЬС: защита одноразового пропуска ТК Энергия и индексация истории въездов.
begin;

-- История посещений хранится в energy_vehicle_passes: одна строка = один заказанный пропуск.
-- После въезда и выезда запись остаётся в таблице навсегда и не может быть повторно активирована.
create index if not exists energy_vehicle_passes_entered_at_idx
  on public.energy_vehicle_passes(entered_at desc)
  where entered_at is not null;

create or replace function public.guard_energy_vehicle_pass_lifecycle()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- Не позволяем задним числом менять саму заявку и её владельца.
  if new.plate_number is distinct from old.plate_number
     or new.plate_normalized is distinct from old.plate_normalized
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at then
    raise exception 'Данные зарегистрированного пропуска изменять нельзя.';
  end if;

  -- Использованный или отклонённый пропуск является окончательным.
  if old.status in ('exited', 'denied') then
    raise exception 'Этот пропуск закрыт. Для нового въезда ТК Энергия должна зарегистрировать новый пропуск.';
  end if;

  if old.status = 'expected' and new.status = 'inside' then
    new.entered_at := now();
    new.entered_by := auth.uid();
    new.exited_at := null;
    new.exited_by := null;
  elsif old.status = 'expected' and new.status = 'denied' then
    new.entered_at := null;
    new.entered_by := null;
    new.exited_at := null;
    new.exited_by := null;
  elsif old.status = 'inside' and new.status = 'exited' then
    new.entered_at := old.entered_at;
    new.entered_by := old.entered_by;
    new.exited_at := now();
    new.exited_by := auth.uid();
  else
    raise exception 'Недопустимое изменение статуса пропуска: % → %.', old.status, new.status;
  end if;

  return new;
end;
$$;

revoke all on function public.guard_energy_vehicle_pass_lifecycle() from public;

drop trigger if exists energy_vehicle_pass_lifecycle_guard on public.energy_vehicle_passes;
create trigger energy_vehicle_pass_lifecycle_guard
before update on public.energy_vehicle_passes
for each row execute function public.guard_energy_vehicle_pass_lifecycle();

commit;
