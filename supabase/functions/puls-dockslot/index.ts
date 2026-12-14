import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const datePlusOne = (date: string) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

type RegistryAction = "keep" | "replace" | "delete";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const authHeader = req.headers.get("Authorization") || "";
  const userClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authHeader } } });
  const { data: authData, error: authError } = await userClient.auth.getUser();
  if (authError || !authData.user) return json({ error: "Требуется авторизация." }, 401);

  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  const { data: profile } = await admin.from("profiles").select("id,role,is_active")
    .eq("id", authData.user.id).maybeSingle();
  if (!profile?.is_active || !["dispatcher", "admin"].includes(profile.role)) {
    return json({ error: "Интеграция доступна только диспетчеру и администратору." }, 403);
  }

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Некорректный JSON." }, 400); }
  const action = String(body.action || "");
  const requestId = String(body.request_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(requestId)) return json({ error: "Некорректный идентификатор заявки." }, 400);

  const { data: request, error: requestError } = await admin.from("transport_requests")
    .select("id,request_no,business_unit_id,transport_date,status,request_comment,dispatcher_comment,registry_file_path,registry_file_name,to_unit_id,to_other_address")
    .eq("id", requestId).maybeSingle();
  if (requestError || !request) return json({ error: "Заявка не найдена." }, 404);

  const { data: sourceUnit } = await admin.from("business_units").select("kind")
    .eq("id", request.business_unit_id).maybeSingle();
  if (sourceUnit?.kind !== "BE") return json({ error: "Интеграция доступна только для заявок от БЕ." }, 409);

  let isRcDestination = false;
  if (request.to_unit_id) {
    const { data: destination } = await admin.from("business_units").select("kind").eq("id", request.to_unit_id).maybeSingle();
    isRcDestination = destination?.kind === "RC";
  } else if (typeof request.to_other_address === "string" && request.to_other_address.trim()) {
    const { data: rcUnits } = await admin.from("business_units").select("address").eq("kind", "RC").eq("is_active", true);
    const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
    isRcDestination = (rcUnits || []).some((unit) => unit.address && normalize(unit.address) === normalize(request.to_other_address));
  }
  if (!isRcDestination) return json({ error: "Бронирование DockSlot доступно только для заявок с получателем РЦ." }, 409);

  const dockUrl = Deno.env.get("DOCKSLOT_INTEGRATION_URL") || "";
  const dockSecret = Deno.env.get("DOCKSLOT_INTEGRATION_SECRET") || "";
  if (!dockUrl || !dockSecret) return json({ error: "Интеграция DockSlot не настроена на сервере ПУЛЬС." }, 503);

  const arrivalDate = datePlusOne(request.transport_date);
  const callDock = async (payload: Record<string, unknown>) => {
    const response = await fetch(dockUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-puls-integration-secret": dockSecret },
      body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(String(result.error || `DockSlot HTTP ${response.status}`));
    return result;
  };

  try {
    if (action === "availability") {
      if (request.status !== "confirmed") return json({ error: "Сначала переведите заявку в статус «Подтверждена»." }, 409);
      const result = await callDock({ action: "availability", request_id: request.id, arrival_date: arrivalDate });
      return json({ ...result, departure_date: request.transport_date, arrival_date: arrivalDate });
    }

    if (action === "reserve" || action === "update") {
      if (request.status !== "confirmed") return json({ error: "Бронь возможна только для подтверждённой заявки." }, 409);
      const slotHour = Number(body.slot_hour);
      if (!Number.isInteger(slotHour) || slotHour < 0 || slotHour > 23) {
        return json({ error: "Некорректный час прибытия. Допустимы интервалы от 00:00 до 23:00." }, 400);
      }

      const requestedRegistryAction = typeof body.registry_action === "string"
        ? body.registry_action.trim().toLowerCase()
        : "";
      if (requestedRegistryAction && !["keep", "replace", "delete"].includes(requestedRegistryAction)) {
        return json({ error: "Некорректное действие с реестром. Допустимы keep, replace или delete." }, 400);
      }

      // An attached PULSE registry is sent as a signed URL. If the PULSE row
      // has no registry, default to keep so DockSlot's copy is not erased.
      const registryAction: RegistryAction = (requestedRegistryAction as RegistryAction) ||
        (request.registry_file_path ? "replace" : "keep");
      if (registryAction === "delete" && request.registry_file_path) {
        return json({ error: "Сначала удалите вложение из заявки ПУЛЬС, затем отдельно синхронизируйте явное удаление в DockSlot." }, 409);
      }
      let registryUrl: string | null = null;
      if (registryAction === "replace") {
        if (!request.registry_file_path) return json({ error: "Нельзя заменить реестр: файл не прикреплён к заявке ПУЛЬС." }, 409);
        const { data: signed, error: signError } = await admin.storage.from("dispatch-files")
          .createSignedUrl(request.registry_file_path, 120);
        if (signError || !signed?.signedUrl) throw new Error("Не удалось подготовить защищённую ссылку на реестр ПУЛЬС.");
        registryUrl = signed.signedUrl;
      }

      const syncPayload: Record<string, unknown> = {
        action,
        request_id: request.id,
        request_no: request.request_no,
        business_unit_id: request.business_unit_id,
        arrival_date: arrivalDate,
        slot_hour: slotHour,
        comment: request.request_comment || request.dispatcher_comment || "",
        registry_action: registryAction,
      };
      if (registryAction === "replace") {
        syncPayload.registry_url = registryUrl;
        syncPayload.registry_name = request.registry_file_name || "registry.xlsx";
      }

      const result = await callDock(syncPayload);
      const { error: saveError } = await admin.from("transport_requests").update({
        rc_arrival_slot_date: arrivalDate,
        rc_arrival_slot_hour: slotHour,
        rc_arrival_slot_source: "dockslot",
        dockslot_booking_id: result.booking_id,
        dockslot_arrival_date: arrivalDate,
        dockslot_slot_hour: slotHour,
        dockslot_sync_status: "booked",
        dockslot_sync_error: null,
        dockslot_synced_at: new Date().toISOString(),
      }).eq("id", request.id);
      if (saveError) throw new Error("Бронь создана в DockSlot, но не удалось сохранить связь в ПУЛЬС: " + saveError.message);

      await admin.from("dockslot_integration_events").insert({
        request_id: request.id,
        direction: "puls_to_dockslot",
        event_type: action,
        status: "success",
        details: {
          arrival_date: arrivalDate,
          slot_hour: slotHour,
          booking_id: result.booking_id,
          registry_action: registryAction,
        },
      });
      return json({ ...result, registry_action: registryAction });
    }

    if (action === "cancel") {
      const result = await callDock({ action: "cancel", request_id: request.id });
      await admin.from("transport_requests").update({
        dockslot_booking_id: null, dockslot_arrival_date: null, dockslot_slot_hour: null,
        rc_arrival_slot_date: null, rc_arrival_slot_hour: null, rc_arrival_slot_source: null,
        dockslot_sync_status: "cancelled", dockslot_sync_error: null,
        dockslot_synced_at: new Date().toISOString(),
      }).eq("id", request.id);
      await admin.from("dockslot_integration_events").insert({
        request_id: request.id, direction: "puls_to_dockslot", event_type: "cancel",
        status: "success", details: result,
      });
      return json(result);
    }

    return json({ error: "Неизвестное действие." }, 400);
  } catch (e) {
    const message = e instanceof Error ? e.message : "Ошибка обмена с DockSlot.";
    await admin.from("transport_requests").update({
      dockslot_sync_status: "error", dockslot_sync_error: message.slice(0, 500),
    }).eq("id", request.id);
    await admin.from("dockslot_integration_events").insert({
      request_id: request.id, direction: "puls_to_dockslot", event_type: action || "unknown",
      status: "error", details: { message: message.slice(0, 500) },
    });
    return json({ error: message }, 502);
  }
});
