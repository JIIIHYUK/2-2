import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.110.0";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-class-session",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const GUEST_ID = "2-2 방문자";
const MAX_FULL_SCHEDULES = 250;
const OVERLOAD_VIEW_LIMIT = 150;
const MAX_RESPONSE_BYTES = 500_000;
const BACKUP_BUCKET = "class-calendar-backups";
const BACKUP_FILE = "2-2 일정 백업.json";

function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function backupAndOptimize() {
  const { data: backupResult, error: backupError } = await supabase.rpc("class_backup_and_optimize");
  const backupId = Array.isArray(backupResult) ? backupResult[0]?.backup_id : null;
  if (backupError || !backupId) return false;

  const { data: backup } = await supabase
    .from("class_schedule_backups")
    .select("snapshot")
    .eq("id", backupId)
    .maybeSingle();
  if (!backup) return false;

  const { data: buckets, error: bucketListError } = await supabase.storage.listBuckets();
  if (bucketListError) return false;
  if (!(buckets ?? []).some((bucket) => bucket.id === BACKUP_BUCKET)) {
    const { error: createError } = await supabase.storage.createBucket(BACKUP_BUCKET, { public: false });
    if (createError) return false;
  }

  const backupBody = new Blob([JSON.stringify(backup.snapshot, null, 2)], { type: "application/json" });
  const { error: uploadError } = await supabase.storage
    .from(BACKUP_BUCKET)
    .upload(BACKUP_FILE, backupBody, { contentType: "application/json; charset=utf-8", upsert: true });
  return !uploadError;
}

async function authenticate(req: Request) {
  const token = req.headers.get("x-class-session") ?? "";
  if (!token) return null;
  const tokenHash = await sha256(token);
  const { data } = await supabase
    .from("class_student_sessions")
    .select("student_id, expires_at")
    .eq("token_hash", tokenHash)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (!data) return null;
  const { data: account } = await supabase
    .from("class_student_accounts")
    .select("is_admin")
    .eq("student_id", data.student_id)
    .eq("is_active", true)
    .maybeSingle();
  if (!account) return null;
  await supabase.from("class_student_sessions").update({ last_seen_at: new Date().toISOString() }).eq("token_hash", tokenHash);
  return { studentId: data.student_id as string, tokenHash, isAdmin: account.is_admin === true };
}

function cleanSchedule(input: Record<string, unknown>) {
  const value = (key: string, max: number) => String(input[key] ?? "").trim().slice(0, max);
  const title = value("title", 80);
  const startDate = value("startDate", 10);
  const endDate = value("endDate", 10);
  const teacher = value("teacher", 50);
  const period = value("period", 30);
  const details = value("details", 1000);
  const supplies = value("supplies", 300);
  const subject = value("subject", 30);
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!title || !teacher || !period || !subject || !datePattern.test(startDate) || !datePattern.test(endDate) || endDate < startDate) return null;
  return { title, start_date: startDate, end_date: endDate, teacher, period, details, supplies, subject };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: JSON_HEADERS });
  if (req.method !== "POST") return respond({ error: "method_not_allowed" }, 405);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return respond({ error: "invalid_json" }, 400); }
  const action = String(body.action ?? "");

  if (action === "login") {
    const studentId = String(body.studentId ?? "").trim();
    const password = String(body.password ?? "").trim();
    if (studentId !== "권순범 선생님" || !/^\d{6}$/.test(password)) {
      return respond({ error: "invalid_credentials" }, 401);
    }

    const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
    const ipHash = await sha256(forwarded);
    const cutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const { count } = await supabase
      .from("class_login_attempts")
      .select("id", { count: "exact", head: true })
      .eq("student_id", studentId)
      .eq("ip_hash", ipHash)
      .eq("success", false)
      .gte("attempted_at", cutoff);
    if ((count ?? 0) >= 5) return respond({ error: "too_many_attempts" }, 429);

    const { data: valid, error: verifyError } = await supabase.rpc("class_check_password", {
      p_student_id: studentId,
      p_password: password,
    });
    const success = !verifyError && valid === true;
    await supabase.from("class_login_attempts").insert({ student_id: studentId, ip_hash: ipHash, success });
    if (!success) return respond({ error: "invalid_credentials" }, 401);

    const token = newToken();
    const tokenHash = await sha256(token);
    const expiresAt = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
    await supabase.from("class_student_sessions").delete().eq("student_id", studentId);
    const { error } = await supabase.from("class_student_sessions").insert({ token_hash: tokenHash, student_id: studentId, expires_at: expiresAt });
    if (error) return respond({ error: "session_failed" }, 500);
    return respond({ token, studentId, expiresAt });
  }

  const session = await authenticate(req);

  if (action === "logout") {
    if (session) await supabase.from("class_student_sessions").delete().eq("token_hash", session.tokenHash);
    return respond({ ok: true });
  }

  if (action === "schedules") {
    const { count, error: countError } = await supabase
      .from("class_schedules")
      .select("id", { count: "exact", head: true });
    if (countError) return respond({ error: "schedule_count_failed" }, 500);

    const totalCount = count ?? 0;
    let overloaded = totalCount > MAX_FULL_SCHEDULES;
    let backupReady = false;

    if (overloaded) {
      backupReady = await backupAndOptimize();
    }

    let query = supabase
      .from("class_schedules")
      .select("id, server_revision, title, start_date, end_date, teacher, period, details, supplies, subject, created_by, client_created_at, created_at")
      .order("server_revision", { ascending: !overloaded });
    if (overloaded) query = query.limit(OVERLOAD_VIEW_LIMIT);

    const { data, error } = await query;
    if (error) return respond({ error: "schedule_read_failed" }, 500);
    let schedules = data ?? [];
    if (overloaded) schedules.reverse();

    if (!overloaded && new TextEncoder().encode(JSON.stringify(schedules)).byteLength > MAX_RESPONSE_BYTES) {
      overloaded = true;
      schedules = schedules.slice(-OVERLOAD_VIEW_LIMIT);
      backupReady = await backupAndOptimize();
    }

    return respond({
      studentId: session?.studentId ?? GUEST_ID,
      isAdmin: session?.isAdmin ?? false,
      serverTime: new Date().toISOString(),
      schedules,
      totalCount,
      outputCount: schedules.length,
      overloaded,
      backupReady,
    });
  }

  if (action === "add_schedule") {
    const cleaned = cleanSchedule(body);
    if (!cleaned) return respond({ error: "invalid_schedule" }, 400);
    const clientTime = typeof body.clientCreatedAt === "string" && !Number.isNaN(Date.parse(body.clientCreatedAt)) ? body.clientCreatedAt : null;
    const { data, error } = await supabase
      .from("class_schedules")
      .insert({ ...cleaned, created_by: session?.studentId ?? GUEST_ID, client_created_at: clientTime })
      .select("id, server_revision, title, start_date, end_date, teacher, period, details, supplies, subject, created_by, client_created_at, created_at")
      .single();
    if (error) return respond({ error: "schedule_write_failed" }, 500);
    return respond({ schedule: data }, 201);
  }

  if (action === "update_schedule") {
    if (!session?.isAdmin) return respond({ error: "forbidden" }, 403);
    const id = String(body.id ?? "").trim();
    const cleaned = cleanSchedule(body);
    if (!cleaned || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      return respond({ error: "invalid_schedule" }, 400);
    }
    const { data, error } = await supabase
      .from("class_schedules")
      .update(cleaned)
      .eq("id", id)
      .select("id, server_revision, title, start_date, end_date, teacher, period, details, supplies, subject, created_by, client_created_at, created_at")
      .maybeSingle();
    if (error) return respond({ error: "schedule_update_failed" }, 500);
    if (!data) return respond({ error: "schedule_not_found" }, 404);
    return respond({ schedule: data });
  }

  if (action === "delete_schedule") {
    if (!session?.isAdmin) return respond({ error: "forbidden" }, 403);
    const id = String(body.id ?? "").trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      return respond({ error: "invalid_schedule_id" }, 400);
    }
    const { data, error } = await supabase
      .from("class_schedules")
      .delete()
      .eq("id", id)
      .select("id")
      .maybeSingle();
    if (error) return respond({ error: "schedule_delete_failed" }, 500);
    if (!data) return respond({ error: "schedule_not_found" }, 404);
    return respond({ deletedId: data.id });
  }

  return respond({ error: "unknown_action" }, 400);
});
