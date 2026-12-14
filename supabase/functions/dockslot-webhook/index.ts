import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type,x-dockslot-webhook-secret", "Access-Control-Allow-Methods": "POST,OPTIONS" };
const json = (body: unknown, status=200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type":"application/json" } });
const dateOk = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const minusOne = (date: string) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate()-1); return d.toISOString().slice(0,10); };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers:cors });
  if (req.method !== "POST") return json({error:"Method not allowed"},405);
  const expected = Deno.env.get("DOCKSLOT_WEBHOOK_SECRET") || "";
  const supplied = req.headers.get("x-dockslot-webhook-secret") || "";
  const enc = new TextEncoder();
  const [a,b] = await Promise.all([crypto.subtle.digest("SHA-256",enc.encode(expected)),crypto.subtle.digest("SHA-256",enc.encode(supplied))]);
  if (!expected || !supplied || !Array.from(new Uint8Array(a)).every((v,i)=>v===new Uint8Array(b)[i])) return json({error:"Unauthorized"},401);

  const db = createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false}});
  let body: Record<string,unknown>;
  try { body = await req.json(); } catch { return json({error:"Invalid JSON"},400); }
  const requestId = String(body.request_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(requestId)) return json({error:"Invalid request_id"},400);
  const action = String(body.action || "");

  const {data: request,error: reqErr} = await db.from("transport_requests")
    .select("id,registry_file_path,registry_file_name,dockslot_booking_id").eq("id",requestId).maybeSingle();
  if (reqErr || !request) return json({error:"PULSE request not found"},404);

  if (action === "cancel") {
    const {error} = await db.from("transport_requests").update({
      dockslot_booking_id:null,dockslot_arrival_date:null,dockslot_slot_hour:null,
      rc_arrival_slot_date:null,rc_arrival_slot_hour:null,rc_arrival_slot_source:null,
      dockslot_sync_status:"cancelled",dockslot_sync_error:null,dockslot_synced_at:new Date().toISOString()
    }).eq("id",requestId);
    if (error) return json({error:error.message},500);
    await db.from("dockslot_integration_events").insert({request_id:requestId,direction:"dockslot_to_puls",event_type:"cancel",status:"success"});
    return json({ok:true});
  }

  const arrivalDate = body.arrival_date;
  const slotHour = Number(body.slot_hour);
  if (!dateOk(arrivalDate) || !Number.isInteger(slotHour) || slotHour < 0 || slotHour > 23) return json({error:"Invalid arrival slot. Supported hours are 00:00–23:00."},400);
  const comment = typeof body.comment === "string" ? body.comment.slice(0,320) : "";
  const registryUrl = typeof body.registry_url === "string" ? body.registry_url : "";
  const registryName = typeof body.registry_name === "string" ? body.registry_name.slice(0,180) : "";
  let newPath: string | null = null;
  if (registryUrl) {
    const ext = (registryName.split(".").pop() || "").toLowerCase();
    if (!["xlsx","xls","csv","ods"].includes(ext)) return json({error:"Invalid registry format"},400);
    const response = await fetch(registryUrl);
    if (!response.ok) return json({error:"Could not download DockSlot registry"},502);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length || bytes.length > 20*1024*1024) return json({error:"Registry size is invalid"},413);
    newPath = `requests/${requestId}/${crypto.randomUUID()}.${ext}`;
    const {error: uploadError} = await db.storage.from("dispatch-files").upload(newPath,bytes,{upsert:false,contentType:response.headers.get("content-type")||"application/octet-stream"});
    if (uploadError) return json({error:uploadError.message},502);
  }
  const {error:updateError} = await db.from("transport_requests").update({
    transport_date:minusOne(arrivalDate),
    request_comment:comment || null,
    // DockSlot may send booking updates without a registry. In that case,
    // preserve the registry already attached in PULSE instead of clearing it.
    registry_file_path:newPath ?? request.registry_file_path,
    registry_file_name:newPath ? registryName : request.registry_file_name,
    dockslot_arrival_date:arrivalDate,dockslot_slot_hour:slotHour,
    rc_arrival_slot_date:arrivalDate,rc_arrival_slot_hour:slotHour,rc_arrival_slot_source:"dockslot",
    dockslot_sync_status:"booked",dockslot_sync_error:null,dockslot_synced_at:new Date().toISOString()
  }).eq("id",requestId);
  if (updateError) {
    if (newPath) await db.storage.from("dispatch-files").remove([newPath]);
    return json({error:updateError.message},409);
  }
  // Remove the previous object only after a replacement was uploaded and saved.
  if (newPath && request.registry_file_path && request.registry_file_path !== newPath) {
    await db.storage.from("dispatch-files").remove([request.registry_file_path]);
  }
  await db.from("dockslot_integration_events").insert({
    request_id:requestId,direction:"dockslot_to_puls",event_type:"upsert",status:"success",
    details:{
      arrival_date:arrivalDate,
      slot_hour:slotHour,
      registry_updated:!!newPath,
      registry_action:newPath ? "replaced" : "kept"
    }
  });
  return json({ok:true,arrival_date:arrivalDate,slot_hour:slotHour});
});
