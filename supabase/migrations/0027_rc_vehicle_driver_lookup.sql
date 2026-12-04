-- 0027: add driver name to RC vehicle reference for three-way auto-fill.
-- Apply after 0026_rc_shipment_driver_double_routes.sql.

alter table public.rc_shipment_vehicles
  add column if not exists driver_name varchar(180);

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'rc_shipment_vehicles_driver_name_valid'
      and conrelid = 'public.rc_shipment_vehicles'::regclass
  ) then
    alter table public.rc_shipment_vehicles
      add constraint rc_shipment_vehicles_driver_name_valid
      check (
        driver_name is null
        or (driver_name = btrim(driver_name) and length(driver_name) between 2 and 180)
      );
  end if;
end;
$$;

comment on column public.rc_shipment_vehicles.driver_name is
  'ФИО водителя, связанное с номером автомобиля и телефоном для автозаполнения карточки рейса';

notify pgrst, 'reload schema';
