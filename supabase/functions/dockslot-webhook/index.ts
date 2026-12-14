import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type,x-dockslot-webhook-secret",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });

const dateOk = (value: unknown) =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

const minusOne = (date: string) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

type RegistryAction = "keep" | "replace" | "delete";

const sha256Hex = async (bytes: Uint8Array) => {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const expected = Deno.env.get("DOCKSLOT_WEBHOOK_SECRET") || "";
  const supplied = req.headers.get("x-dockslot-webhook-secret") || "";
  const encoder = new TextEncoder();
  const [expectedHash, suppliedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
    crypto.subtle.digest("SHA-256", encoder.encode(supplied)),
  ]);
  const expectedBytes = new Uint8Array(expectedHash);
  const suppliedBytes = new Uint8Array(suppliedHash);
  const authenticated = expectedBytes.length === suppliedBytes.length &&
    expectedBytes.every((value, index) => value === suppliedBytes[index]);
  if (!expected || !supplied || !authenticated) return json({ error: "Unauthorized" }, 401);

  const db = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false } },
  );

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const requestId = String(body.request_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(requestId)) return json({ error: "Invalid request_id" }, 400);
  const action = String(body.action || "");

  const { data: request, error: requestError } = await db.from("transport_requests")
    .select("id,registry_file_path,registry_file_name,dockslot_booking_id")
    .eq("id", requestId)
    .maybeSingle();
  if (requestError || !request) return json({ error: "PULSE request not found" }, 404);

  if (action === "cancel") {
    const { error } = await db.from("transport_requests").update({
      dockslot_booking_id: null,
      dockslot_arrival_date: null,
      dockslot_slot_hour: null,
      rc_arrival_slot_date: null,
      rc_arrival_slot_hour: null,
      rc_arrival_slot_source: null,
      dockslot_sync_status: "cancelled",
      dockslot_sync_error: null,
      dockslot_synced_at: new Date().toISOString(),
    }).eq("id", requestId);
    if (error) return json({ error: error.message }, 500);

    await db.from("dockslot_integration_events").insert({
      request_id: requestId,
      direction: "dockslot_to_puls",
      event_type: "cancel",
      status: "success",
      details: { registry_action: "keep" },
    });
    return json({ ok: true, registry_action: "keep" });
  }

  const arrivalDate = body.arrival_date;
  const slotHour = Number(body.slot_hour);
  if (!dateOk(arrivalDate) || !Number.isInteger(slotHour) || slotHour < 0 || slotHour > 23) {
    return json({ error: "Invalid arrival slot. Supported hours are 00:00–23:00." }, 400);
  }

  const comment = typeof body.comment === "string" ? body.comment.slice(0, 320) : "";
  const registryUrl = typeof body.registry_url === "string" ? body.registry_url.trim() : "";
  const requestedRegistryAction = typeof body.registry_action === "string"
    ? body.registry_action.trim().toLowerCase()
    : "";

  if (requestedRegistryAction && !["keep", "replace", "delete"].includes(requestedRegistryAction)) {
    return json({ error: "Invalid registry_action. Use keep, replace or delete." }, 400);
  }

  // Backward compatibility: old DockSlot callers send a URL but no action.
  // An absent/empty URL is NEVER interpreted as a deletion.
  const registryAction: RegistryAction = (requestedRegistryAction as RegistryAction) ||
    (registryUrl ? "replace" : "keep");

  if (registryAction === "replace" && !registryUrl) {
    return json({ error: "registry_action=replace requires registry_url." }, 400);
  }
  if (registryAction !== "replace" && registryUrl) {
    return json({ error: `registry_url must be omitted when registry_action=${registryAction}.` }, 400);
  }

  let newPath: string | null = null;
  let newRegistryName: string | null = null;
  if (registryAction === "replace") {
    const registryName = typeof body.registry_name === "string" ? body.registry_name.trim().slice(0, 180) : "";
    const extension = (registryName.split(".").pop() || "").toLowerCase();
    if (!registryName || !["xlsx", "xls", "csv", "ods"].includes(extension)) {
      return json({ error: "Invalid registry format or missing registry_name." }, 400);
    }

    const response = await fetch(registryUrl);
    if (!response.ok) return json({ error: "Could not download DockSlot registry" }, 502);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length || bytes.length > 20 * 1024 * 1024) {
      return json({ error: "Registry size is invalid" }, 413);
    }

    // Content-addressed path makes repeated webhook deliveries idempotent:
    // identical bytes for this request resolve to the same Storage object.
    const contentHash = await sha256Hex(bytes);
    newPath = `requests/${requestId}/${contentHash}.${extension}`;
    const { error: uploadError } = await db.storage.from("dispatch-files").upload(newPath, bytes, {
      upsert: true,
      contentType: response.headers.get("content-type") || "application/octet-stream",
    });
    if (uploadError) return json({ error: `Could not save registry in PULSE: ${uploadError.message}` }, 502);
    newRegistryName = registryName;
  }

  const updatePayload: Record<string, unknown> = {
    transport_date: minusOne(arrivalDate),
    request_comment: comment || null,
    dockslot_arrival_date: arrivalDate,
    dockslot_slot_hour: slotHour,
    rc_arrival_slot_date: arrivalDate,
    rc_arrival_slot_hour: slotHour,
    rc_arrival_slot_source: "dockslot",
    dockslot_sync_status: "booked",
    dockslot_sync_error: null,
    dockslot_synced_at: new Date().toISOString(),
  };

  // Keep is the default: do not touch either registry column.
  if (registryAction === "replace") {
    updatePayload.registry_file_path = newPath;
    updatePayload.registry_file_name = newRegistryName;
  } else if (registryAction === "delete") {
    updatePayload.registry_file_path = null;
    updatePayload.registry_file_name = null;
  }

  const { error: updateError } = await db.from("transport_requests")
    .update(updatePayload)
    .eq("id", requestId);

  if (updateError) {
    if (newPath && newPath !== request.registry_file_path) {
      const { data: pathInUse, error: checkError } = await db.from("transport_requests")
        .select("id").eq("registry_file_path", newPath).limit(1).maybeSingle();
      // On uncertainty, retain the uploaded object rather than risk deleting a
      // file another concurrent webhook invocation has already attached.
      if (!checkError && !pathInUse) await db.storage.from("dispatch-files").remove([newPath]);
    }
    return json({ error: updateError.message }, 409);
  }

  // Old object is removed only after the new DB reference is committed.
  let cleanupWarning: string | null = null;
  const shouldRemoveOld = registryAction === "replace" || registryAction === "delete";
  if (shouldRemoveOld && request.registry_file_path && request.registry_file_path !== newPath) {
    const { error: removeError } = await db.storage.from("dispatch-files").remove([request.registry_file_path]);
    if (removeError) cleanupWarning = removeError.message;
  }

  const registryChanged = registryAction === "replace" &&
    (request.registry_file_path !== newPath || request.registry_file_name !== newRegistryName);
  const eventDetails: Record<string, unknown> = {
    arrival_date: arrivalDate,
    slot_hour: slotHour,
    registry_updated: registryChanged,
    registry_action: registryAction,
    old_registry_file_name: request.registry_file_name || null,
    new_registry_file_name: registryAction === "replace" ? newRegistryName :
      registryAction === "delete" ? null : request.registry_file_name || null,
  };
  if (cleanupWarning) eventDetails.registry_cleanup_warning = cleanupWarning.slice(0, 300);

  await db.from("dockslot_integration_events").insert({
    request_id: requestId,
    direction: "dockslot_to_puls",
    event_type: "upsert",
    status: "success",
    details: eventDetails,
  });

  return json({
    ok: true,
    arrival_date: arrivalDate,
    slot_hour: slotHour,
    registry_action: registryAction,
    registry_updated: registryChanged,
    ...(cleanupWarning ? { registry_cleanup_warning: cleanupWarning } : {}),
  });
});
