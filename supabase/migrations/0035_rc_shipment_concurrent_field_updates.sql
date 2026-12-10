-- 0035: safe concurrent editing of one RC shipment by multiple users.
-- Apply after 0034_security_observer_notification_access.sql.
-- The RPC compares only fields being changed, under a row lock. Changes to
-- different fields are merged; a same-field conflict is returned to the client.

begin;

create or replace function public.update_rc_shipment_fields(
  p_shipment_id uuid,
  p_original_values jsonb,
  p_changes jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_current public.rc_shipments%rowtype;
  v_updated public.rc_shipments%rowtype;
  v_field text;
  v_conflicts text[] := array[]::text[];
  v_set_clause text;
begin
  if auth.uid() is null then
    raise exception 'Требуется авторизация.' using errcode = '42501';
  end if;

  if not public.rc_shipment_can_access() then
    raise exception 'Нет доступа к модулю отгрузки.' using errcode = '42501';
  end if;

  if p_shipment_id is null
    or p_changes is null
    or jsonb_typeof(p_changes) <> 'object'
    or p_original_values is null
    or jsonb_typeof(p_original_values) <> 'object' then
    raise exception 'Некорректные параметры сохранения карточки рейса.' using errcode = '22023';
  end if;

  if p_changes = '{}'::jsonb then
    return jsonb_build_object('status', 'unchanged');
  end if;

  -- Explicit allowlist: the function cannot be used to modify system,
  -- integration, audit, or generated columns.
  for v_field in select jsonb_object_keys(p_changes) loop
    if v_field <> all (array[
      'business_unit_id', 'is_double_trip', 'second_business_unit_id',
      'driver_name', 'plan_time', 'trip_number', 'arrival_time', 'gate',
      'vehicle_number', 'phone', 'is_not_redeemed', 'is_refrigerated',
      'loading_start', 'loading_end', 'departure_time', 'loader_id',
      'kdkz', 'im_stock', 'kdk', 'auto_fill_move'
    ]::text[]) then
      raise exception 'Поле % не разрешено для сохранения через эту функцию.', v_field
        using errcode = '42501';
    end if;

    if not (p_original_values ? v_field) then
      raise exception 'Для поля % отсутствует исходное значение.', v_field
        using errcode = '22023';
    end if;
  end loop;

  -- Serialize concurrent saves of the same shipment. After the lock is
  -- acquired, v_current contains the latest committed version of the row.
  select *
    into v_current
    from public.rc_shipments
   where id = p_shipment_id
   for update;

  if not found then
    raise exception 'Рейс не найден или уже недоступен.' using errcode = 'P0002';
  end if;

  -- Reject only overlapping edits. If a colleague changed another field,
  -- this user's update can safely proceed without overwriting that value.
  for v_field in select jsonb_object_keys(p_changes) loop
    if (to_jsonb(v_current) -> v_field) is distinct from (p_original_values -> v_field)
      and (to_jsonb(v_current) -> v_field) is distinct from (p_changes -> v_field) then
      v_conflicts := array_append(v_conflicts, v_field);
    end if;
  end loop;

  if cardinality(v_conflicts) > 0 then
    return jsonb_build_object(
      'status', 'conflict',
      'conflicts', to_jsonb(v_conflicts),
      'current_row', to_jsonb(v_current)
    );
  end if;

  -- Do not issue an UPDATE when every requested value has already been
  -- entered by another user. Otherwise update only the submitted columns.
  select string_agg(
           format('%1$I = (jsonb_populate_record(NULL::public.rc_shipments, $1)).%1$I', keys.key),
           ', ' order by keys.key
         )
    into v_set_clause
    from jsonb_object_keys(p_changes) as keys(key)
   where (to_jsonb(v_current) -> keys.key) is distinct from (p_changes -> keys.key);

  if v_set_clause is null then
    return jsonb_build_object('status', 'unchanged', 'current_row', to_jsonb(v_current));
  end if;

  execute format(
    'update public.rc_shipments set %s where id = $2 returning *',
    v_set_clause
  )
  into v_updated
  using p_changes, p_shipment_id;

  return jsonb_build_object('status', 'saved', 'current_row', to_jsonb(v_updated));
end;
$$;

revoke all on function public.update_rc_shipment_fields(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.update_rc_shipment_fields(uuid, jsonb, jsonb) to authenticated;

notify pgrst, 'reload schema';

commit;
