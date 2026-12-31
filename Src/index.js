// NobatYar (نوبت‌یار) — online appointment booking for small businesses.
// Single Cloudflare Worker + D1. No dependencies, no build step.

const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";

export function toEnglishDigits(input) {
  return String(input ?? "").replace(/[۰-۹٠-٩]/g, (ch) => {
    const fa = FA_DIGITS.indexOf(ch);
    return fa >= 0 ? String(fa) : String(AR_DIGITS.indexOf(ch));
  });
}

export function normalizeMobile(input) {
  let num = toEnglishDigits(input).replace(/[\s()-]/g, "");
  if (num.startsWith("+98")) num = "0" + num.slice(3);
  else if (num.startsWith("0098")) num = "0" + num.slice(4);
  else if (num.startsWith("98") && num.length === 12) num = "0" + num.slice(2);
  return /^09\d{9}$/.test(num) ? num : null;
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...extraHeaders },
  });
}

function html(body, status = 200) {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

// ---------- time helpers (Asia/Tehran) ----------

function tehranNow() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date());
  const get = (t) => parts.find((p) => p.type === t).value;
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function weekdayOf(dateStr) {
  return new Date(`${dateStr}T12:00:00Z`).getUTCDay(); // 0=Sunday ... 5=Friday
}

function timeToMinutes(t) {
  const [h, m] = String(t).split(":").map(Number);
  return h * 60 + m;
}

function minutesToTime(mins) {
  const h = String(Math.floor(mins / 60)).padStart(2, "0");
  const m = String(mins % 60).padStart(2, "0");
  return `${h}:${m}`;
}

// ---------- config ----------

const DEFAULT_CONFIG = {
  business_name: "کسب‌وکار من",
  open_time: "09:00",
  close_time: "21:00",
  slot_minutes: "30",
  closed_weekdays: "5",
  booking_days: "14",
};

async function getConfig(db) {
  const { results } = await db.prepare("SELECT key, value FROM config").all();
  const cfg = { ...DEFAULT_CONFIG };
  for (const row of results) cfg[row.key] = row.value;
  return cfg;
}

function closedWeekdaySet(cfg) {
  return new Set(
    String(cfg.closed_weekdays).split(",").map((s) => s.trim()).filter(Boolean).map(Number)
  );
}

function slotTimes(cfg) {
  const open = timeToMinutes(cfg.open_time);
  const close = timeToMinutes(cfg.close_time);
  const step = Math.max(5, Number(cfg.slot_minutes) || 30);
  const slots = [];
  for (let t = open; t + step <= close; t += step) slots.push(minutesToTime(t));
  return slots;
}

function isBookableDate(cfg, dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const today = tehranNow().date;
  const max = addDays(today, Math.max(1, Number(cfg.booking_days) || 14) - 1);
  if (dateStr < today || dateStr > max) return false;
  return !closedWeekdaySet(cfg).has(weekdayOf(dateStr));
}

// ---------- admin session ----------

async function sessionToken(env) {
  const data = new TextEncoder().encode(`nobatyar-session:${env.ADMIN_PASSWORD ?? ""}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function isAdmin(request, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const cookie = request.headers.get("Cookie") ?? "";
  const match = cookie.match(/(?:^|;\s*)nobatyar_admin=([a-f0-9]{64})/);
  if (!match) return false;
  const expected = await sessionToken(env);
  // constant-time-ish compare
  let diff = match[1].length ^ expected.length;
  for (let i = 0; i < Math.min(match[1].length, expected.length); i++) {
    diff |= match[1].charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

function bookingCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return [...bytes].map((b) => chars[b % chars.length]).join("");
}

// ---------- public API ----------

async function apiServices(db) {
  const { results } = await db
    .prepare("SELECT id, name, price_toman, duration_minutes FROM services WHERE active = 1 ORDER BY id")
    .all();
  return json({ ok: true, services: results });
}

async function apiDates(db) {
  const cfg = await getConfig(db);
  const today = tehranNow().date;
  const days = Math.max(1, Number(cfg.booking_days) || 14);
  const closed = closedWeekdaySet(cfg);
  const dates = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(today, i);
    dates.push({ date, weekday: weekdayOf(date), closed: closed.has(weekdayOf(date)) });
  }
  return json({ ok: true, business_name: cfg.business_name, dates });
}

async function apiSlots(db, url) {
  const cfg = await getConfig(db);
  const date = url.searchParams.get("date") ?? "";
  if (!isBookableDate(cfg, date)) return json({ ok: false, error: "این روز قابل رزرو نیست." }, 400);
  const { results } = await db
    .prepare("SELECT time FROM bookings WHERE date = ? AND status = 'active'")
    .bind(date).all();
  const taken = new Set(results.map((r) => r.time));
  const now = tehranNow();
  const slots = slotTimes(cfg).map((time) => ({
    time,
    available: !taken.has(time) && !(date === now.date && timeToMinutes(time) <= now.minutes),
  }));
  return json({ ok: true, date, slots });
}

async function apiBook(db, request) {
  const cfg = await getConfig(db);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: "درخواست نامعتبر است." }, 400); }

  const serviceId = Number(body.service_id);
  const date = String(body.date ?? "");
  const time = String(body.time ?? "");
  const name = String(body.name ?? "").trim().slice(0, 80);
  const mobile = normalizeMobile(body.mobile ?? "");

  if (!Number.isInteger(serviceId) || serviceId <= 0)
    return json({ ok: false, error: "خدمت را انتخاب کنید." }, 400);
  if (name.length < 2)
    return json({ ok: false, error: "نام را وارد کنید." }, 400);
  if (!mobile)
    return json({ ok: false, error: "شماره موبایل معتبر نیست. مثال: 09123456789" }, 400);
  if (!isBookableDate(cfg, date))
    return json({ ok: false, error: "این روز قابل رزرو نیست." }, 400);
  if (!slotTimes(cfg).includes(time))
    return json({ ok: false, error: "این ساعت قابل رزرو نیست." }, 400);
  const now = tehranNow();
  if (date === now.date && timeToMinutes(time) <= now.minutes)
    return json({ ok: false, error: "این ساعت گذشته است." }, 400);

  const service = await db
    .prepare("SELECT id, name, price_toman FROM services WHERE id = ? AND active = 1")
    .bind(serviceId).first();
  if (!service) return json({ ok: false, error: "خدمت پیدا نشد." }, 404);

  const code = bookingCode();
  try {
    await db
      .prepare("INSERT INTO bookings (code, service_id, customer_name, mobile, date, time) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(code, serviceId, name, mobile, date, time).run();
  } catch (err) {
    if (String(err.message).includes("UNIQUE"))
      return json({ ok: false, error: "این ساعت همین الان رزرو شد. ساعت دیگری انتخاب کنید." }, 409);
    throw err;
  }
  return json({
    ok: true,
    booking: { code, service: service.name, price_toman: service.price_toman, date, time, name, mobile },
  }, 201);
}

// ---------- admin API ----------

async function adminLogin(env, request) {
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: "درخواست نامعتبر است." }, 400); }
  if (!env.ADMIN_PASSWORD)
    return json({ ok: false, error: "رمز مدیریت تنظیم نشده است (ADMIN_PASSWORD)." }, 500);
  if (String(body.password ?? "") !== env.ADMIN_PASSWORD)
    return json({ ok: false, error: "رمز اشتباه است." }, 401);
  const token = await sessionToken(env);
  return json({ ok: true }, 200, {
    "Set-Cookie": `nobatyar_admin=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=604800`,
  });
}

async function adminBookings(db) {
  const today = tehranNow().date;
  const { results } = await db
    .prepare(
      `SELECT b.id, b.code, b.customer_name, b.mobile, b.date, b.time, b.status,
              s.name AS service_name, s.price_toman
       FROM bookings b JOIN services s ON s.id = b.service_id
       WHERE b.date >= ? ORDER BY b.date, b.time`
    )
    .bind(today).all();
  return json({ ok: true, bookings: results });
}

async function adminCancel(db, id) {
  const res = await db
    .prepare("UPDATE bookings SET status = 'cancelled' WHERE id = ? AND status = 'active'")
    .bind(id).run();
  if (!res.meta || res.meta.changes === 0)
    return json({ ok: false, error: "رزرو پیدا نشد یا قبلاً لغو شده است." }, 404);
  return json({ ok: true });
}

function cleanServiceInput(body) {
  const name = String(body.name ?? "").trim().slice(0, 80);
  const price = Math.max(0, Math.trunc(Number(toEnglishDigits(body.price_toman ?? 0)) || 0));
  const duration = Math.min(480, Math.max(5, Math.trunc(Number(body.duration_minutes) || 30)));
  return { name, price, duration };
}

async function adminCreateService(db, request) {
  const body = await request.json().catch(() => ({}));
  const { name, price, duration } = cleanServiceInput(body);
  if (name.length < 2) return json({ ok: false, error: "نام خدمت را وارد کنید." }, 400);
  const res = await db
    .prepare("INSERT INTO services (name, price_toman, duration_minutes) VALUES (?, ?, ?)")
    .bind(name, price, duration).run();
  return json({ ok: true, id: res.meta.last_row_id }, 201);
}

async function adminUpdateService(db, id, request) {
  const body = await request.json().catch(() => ({}));
  const { name, price, duration } = cleanServiceInput(body);
  if (name.length < 2) return json({ ok: false, error: "نام خدمت را وارد کنید." }, 400);
  const active = body.active === false || body.active === 0 ? 0 : 1;
  const res = await db
    .prepare("UPDATE services SET name = ?, price_toman = ?, duration_minutes = ?, active = ? WHERE id = ?")
    .bind(name, price, duration, active, id).run();
  if (!res.meta || res.meta.changes === 0) return json({ ok: false, error: "خدمت پیدا نشد." }, 404);
  return json({ ok: true });
}

async function adminDeleteService(db, id) {
  // Soft-delete when bookings reference it, hard-delete otherwise.
  const used = await db.prepare("SELECT COUNT(*) AS c FROM bookings WHERE service_id = ?").bind(id).first();
  if (used && used.c > 0) {
    await db.prepare("UPDATE services SET active = 0 WHERE id = ?").bind(id).run();
  } else {
    await db.prepare("DELETE FROM services WHERE id = ?").bind(id).run();
  }
  return json({ ok: true });
}

async function adminGetConfig(db) {
  return json({ ok: true, config: await getConfig(db) });
}

async function adminPutConfig(db, request) {
  const body = await request.json().catch(() => ({}));
  const allowed = ["business_name", "open_time", "close_time", "slot_minutes", "closed_weekdays", "booking_days"];
  const updates = {};
  for (const key of allowed) {
    if (body[key] === undefined) continue;
    let value = String(body[key]).trim();
    if (key === "business_name") value = value.slice(0, 80);
    if ((key === "open_time" || key === "close_time") && !/^\d{2}:\d{2}$/.test(value))
      return json({ ok: false, error: "قالب ساعت باید HH:MM باشد." }, 400);
    if (key === "slot_minutes" && !(Number(value) >= 5 && Number(value) <= 240))
      return json({ ok: false, error: "طول هر نوبت باید بین ۵ تا ۲۴۰ دقیقه باشد." }, 400);
    if (key === "booking_days" && !(Number(value) >= 1 && Number(value) <= 60))
      return json({ ok: false, error: "بازه رزرو باید بین ۱ تا ۶۰ روز باشد." }, 400);
    if (key === "closed_weekdays") {
      const days = value.split(",").map((s) => s.trim()).filter(Boolean);
      if (!days.every((d) => /^[0-6]$/.test(d)))
        return json({ ok: false, error: "روزهای تعطیل نامعتبر است." }, 400);
      value = days.join(",");
    }
    updates[key] = value;
  }
  if (updates.open_time && updates.close_time &&
      timeToMinutes(updates.open_time) >= timeToMinutes(updates.close_time))
    return json({ ok: false, error: "ساعت شروع باید قبل از ساعت پایان باشد." }, 400);
  for (const [key, value] of Object.entries(updates)) {
    await db
      .prepare("INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .bind(key, value).run();
  }
  return json({ ok: true, config: await getConfig(db) });
}

// ---------- pages ----------

const STYLE = `
  * { box-sizing: border-box; }
  body { font-family: Tahoma, system-ui, sans-serif; background: #f6f7f9; color: #1c1e21;
         margin: 0; padding: 1rem; line-height: 1.9; }
  .wrap { max-width: 640px; margin: 0 auto; }
  h1 { font-size: 1.4rem; margin: .5rem 0; }
  h2 { font-size: 1.05rem; margin: 1.4rem 0 .5rem; }
  .card { background: #fff; border: 1px solid #e3e6ea; border-radius: 14px; padding: 1rem; margin-bottom: 1rem; }
  .grid { display: flex; flex-wrap: wrap; gap: .5rem; }
  button.chip { border: 1px solid #cfd6de; background: #fff; border-radius: 10px;
                padding: .45rem .8rem; cursor: pointer; font: inherit; }
  button.chip[aria-pressed="true"] { background: #0b7a55; color: #fff; border-color: #0b7a55; }
  button.chip:disabled { opacity: .35; cursor: not-allowed; text-decoration: line-through; }
  label { display: block; margin-top: .8rem; font-size: .92rem; }
  input, select { width: 100%; padding: .55rem .7rem; border: 1px solid #cfd6de;
                  border-radius: 10px; font: inherit; background: #fff; }
  .primary { width: 100%; margin-top: 1.1rem; padding: .75rem; border: 0; border-radius: 12px;
             background: #0b7a55; color: #fff; font: inherit; font-size: 1.05rem; cursor: pointer; }
  .primary:disabled { opacity: .5; }
  .error { color: #b3261e; min-height: 1.6em; }
  .ok { background: #e6f4ec; border: 1px solid #0b7a55; border-radius: 14px; padding: 1rem; }
  .code { font-size: 1.6rem; letter-spacing: .2em; direction: ltr; text-align: center; font-weight: bold; }
  table { width: 100%; border-collapse: collapse; font-size: .92rem; }
  th, td { border-bottom: 1px solid #e3e6ea; padding: .4rem; text-align: right; }
  .small { font-size: .85rem; color: #5b6470; }
  .danger { color: #b3261e; border-color: #b3261e; }
`;

function bookingPage(businessName) {
  return `<!doctype html>
<html lang="fa" dir="rtl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>رزرو نوبت | ${escapeHtml(businessName)}</title><style>${STYLE}</style></head>
<body><div class="wrap">
<h1 id="title">رزرو نوبت — ${escapeHtml(businessName)}</h1>
<div id="form">
  <div class="card"><h2>۱. خدمت را انتخاب کنید</h2><div class="grid" id="services"></div></div>
  <div class="card"><h2>۲. روز را انتخاب کنید</h2><div class="grid" id="dates"></div></div>
  <div class="card"><h2>۳. ساعت را انتخاب کنید</h2><div class="grid" id="slots">
    <span class="small">ابتدا روز را انتخاب کنید.</span></div></div>
  <div class="card"><h2>۴. مشخصات شما</h2>
    <label>نام و نام خانوادگی<input id="name" autocomplete="name"></label>
    <label>شماره موبایل<input id="mobile" inputmode="tel" placeholder="09123456789" dir="ltr" style="text-align:left"></label>
    <p class="error" id="error"></p>
    <button class="primary" id="book">ثبت رزرو</button>
  </div>
</div>
<div id="done" hidden></div>
</div>
<script>
const state = { service: null, date: null, time: null };
const $ = (id) => document.getElementById(id);
const jalali = new Intl.DateTimeFormat("fa-IR", { weekday: "long", day: "numeric", month: "long" });
const faNum = (n) => Number(n).toLocaleString("fa-IR");

function chip(label, pressed, disabled, onclick) {
  const b = document.createElement("button");
  b.className = "chip"; b.textContent = label;
  b.setAttribute("aria-pressed", pressed ? "true" : "false");
  b.disabled = !!disabled; b.onclick = onclick;
  return b;
}

async function loadServices() {
  const data = await (await fetch("/api/services")).json();
  const box = $("services"); box.textContent = "";
  for (const s of data.services) {
    box.append(chip(s.name + " — " + faNum(s.price_toman) + " تومان", state.service === s.id, false,
      () => { state.service = s.id; loadServices(); }));
  }
}

async function loadDates() {
  const data = await (await fetch("/api/dates")).json();
  const box = $("dates"); box.textContent = "";
  for (const d of data.dates) {
    const label = jalali.format(new Date(d.date + "T12:00:00")) + (d.closed ? " (تعطیل)" : "");
    box.append(chip(label, state.date === d.date, d.closed,
      () => { state.date = d.date; state.time = null; loadDates(); loadSlots(); }));
  }
}

async function loadSlots() {
  const box = $("slots"); box.textContent = "در حال بارگذاری…";
  const data = await (await fetch("/api/slots?date=" + encodeURIComponent(state.date))).json();
  box.textContent = "";
  if (!data.ok) { box.textContent = data.error; return; }
  for (const s of data.slots) {
    const label = s.time.replace(/\\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]);
    box.append(chip(label, state.time === s.time, !s.available,
      () => { state.time = s.time; loadSlots(); }));
  }
  if (!data.slots.some((s) => s.available))
    box.append(Object.assign(document.createElement("span"),
      { className: "small", textContent: "برای این روز نوبت خالی نیست." }));
}

$("book").onclick = async () => {
  $("error").textContent = "";
  if (!state.service || !state.date || !state.time) {
    $("error").textContent = "خدمت، روز و ساعت را انتخاب کنید."; return;
  }
  $("book").disabled = true;
  const res = await fetch("/api/book", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ service_id: state.service, date: state.date, time: state.time,
      name: $("name").value, mobile: $("mobile").value }),
  });
  const data = await res.json();
  $("book").disabled = false;
  if (!data.ok) { $("error").textContent = data.error; loadSlots(); return; }
  const b = data.booking;
  $("form").hidden = true;
  const done = $("done"); done.hidden = false; done.textContent = "";
  const card = document.createElement("div"); card.className = "ok";
  const when = jalali.format(new Date(b.date + "T12:00:00"));
  card.innerHTML = "<h2>نوبت شما ثبت شد ✅</h2>";
  const lines = [
    "خدمت: " + b.service,
    "زمان: " + when + "، ساعت " + b.time.replace(/\\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]),
    "مبلغ: " + faNum(b.price_toman) + " تومان (پرداخت در محل)",
    "کد رزرو شما:",
  ];
  for (const line of lines) {
    const p = document.createElement("p"); p.textContent = line; card.append(p);
  }
  const code = document.createElement("p"); code.className = "code"; code.textContent = b.code;
  card.append(code);
  done.append(card);
};

loadServices(); loadDates();
</script></body></html>`;
}

function adminPage(loggedIn) {
  if (!loggedIn) {
    return `<!doctype html>
<html lang="fa" dir="rtl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>ورود مدیریت | نوبت‌یار</title><style>${STYLE}</style></head>
<body><div class="wrap"><div class="card">
<h1>ورود مدیریت</h1>
<label>رمز مدیریت<input id="password" type="password"></label>
<p class="error" id="error"></p>
<button class="primary" id="login">ورود</button>
</div></div>
<script>
document.getElementById("login").onclick = async () => {
  const res = await fetch("/admin/login", { method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: document.getElementById("password").value }) });
  const data = await res.json();
  if (data.ok) location.reload();
  else document.getElementById("error").textContent = data.error;
};
</script></body></html>`;
  }
  return `<!doctype html>
<html lang="fa" dir="rtl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>پنل مدیریت | نوبت‌یار</title><style>${STYLE}</style></head>
<body><div class="wrap">
<h1>پنل مدیریت نوبت‌یار</h1>
<p><button class="chip" id="logout">خروج</button> <a href="/">صفحه رزرو</a></p>
<p class="error" id="error"></p>

<div class="card"><h2>رزروهای پیش‌رو</h2><div id="bookings">در حال بارگذاری…</div></div>

<div class="card"><h2>خدمات</h2><div id="services"></div>
<h2>افزودن خدمت</h2>
<label>نام خدمت<input id="svc-name"></label>
<label>قیمت (تومان)<input id="svc-price" inputmode="numeric"></label>
<label>مدت (دقیقه)<input id="svc-duration" inputmode="numeric" value="30"></label>
<button class="primary" id="svc-add">افزودن خدمت</button></div>

<div class="card"><h2>تنظیمات</h2>
<label>نام کسب‌وکار<input id="cfg-business_name"></label>
<label>ساعت شروع<input id="cfg-open_time" dir="ltr" style="text-align:left"></label>
<label>ساعت پایان<input id="cfg-close_time" dir="ltr" style="text-align:left"></label>
<label>طول هر نوبت (دقیقه)<input id="cfg-slot_minutes" inputmode="numeric"></label>
<label>بازه رزرو (روز)<input id="cfg-booking_days" inputmode="numeric"></label>
<label>روزهای تعطیل</label><div class="grid" id="cfg-closed"></div>
<button class="primary" id="cfg-save">ذخیره تنظیمات</button></div>
</div>
<script>
const $ = (id) => document.getElementById(id);
const jalali = new Intl.DateTimeFormat("fa-IR", { weekday: "long", day: "numeric", month: "long" });
const faNum = (n) => Number(n).toLocaleString("fa-IR");
const WEEKDAYS = ["یکشنبه","دوشنبه","سه‌شنبه","چهارشنبه","پنجشنبه","جمعه","شنبه"];
let closedDays = new Set();

async function api(path, options = {}) {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await res.json();
  if (!data.ok) $("error").textContent = data.error || "خطا";
  return data;
}

async function loadBookings() {
  const data = await api("/admin/api/bookings");
  const box = $("bookings"); box.textContent = "";
  if (!data.bookings.length) { box.textContent = "رزروی نیست."; return; }
  const table = document.createElement("table");
  table.innerHTML = "<tr><th>روز</th><th>ساعت</th><th>مشتری</th><th>موبایل</th><th>خدمت</th><th>کد</th><th></th></tr>";
  for (const b of data.bookings) {
    const tr = document.createElement("tr");
    const cells = [
      jalali.format(new Date(b.date + "T12:00:00")), b.time,
      b.customer_name + (b.status === "cancelled" ? " (لغوشده)" : ""),
      b.mobile, b.service_name, b.code,
    ];
    for (const c of cells) {
      const td = document.createElement("td"); td.textContent = c; tr.append(td);
    }
    const td = document.createElement("td");
    if (b.status === "active") {
      const btn = document.createElement("button");
      btn.className = "chip danger"; btn.textContent = "لغو";
      btn.onclick = async () => {
        if (!confirm("این رزرو لغو شود؟")) return;
        await api("/admin/api/bookings/" + b.id + "/cancel", { method: "POST" });
        loadBookings();
      };
      td.append(btn);
    }
    tr.append(td); table.append(tr);
  }
  box.append(table);
}

async function loadServices() {
  const data = await api("/admin/api/services");
  const box = $("services"); box.textContent = "";
  for (const s of data.services) {
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:.4rem;flex-wrap:wrap;margin-bottom:.5rem";
    const name = Object.assign(document.createElement("input"), { value: s.name });
    const price = Object.assign(document.createElement("input"),
      { value: s.price_toman, inputMode: "numeric", title: "قیمت تومان" });
    const dur = Object.assign(document.createElement("input"),
      { value: s.duration_minutes, inputMode: "numeric", title: "دقیقه" });
    for (const el of [name, price, dur]) el.style.width = "auto";
    const save = document.createElement("button");
    save.className = "chip"; save.textContent = "ذخیره";
    save.onclick = async () => {
      await api("/admin/api/services/" + s.id, { method: "PUT",
        body: JSON.stringify({ name: name.value, price_toman: price.value,
          duration_minutes: dur.value, active: true }) });
      loadServices();
    };
    const del = document.createElement("button");
    del.className = "chip danger"; del.textContent = "حذف";
    del.onclick = async () => {
      if (!confirm("این خدمت حذف شود؟")) return;
      await api("/admin/api/services/" + s.id, { method: "DELETE" });
      loadServices();
    };
    row.append(name, price, dur, save, del);
    box.append(row);
  }
}

$("svc-add").onclick = async () => {
  const data = await api("/admin/api/services", { method: "POST",
    body: JSON.stringify({ name: $("svc-name").value, price_toman: $("svc-price").value,
      duration_minutes: $("svc-duration").value }) });
  if (data.ok) { $("svc-name").value = ""; $("svc-price").value = ""; loadServices(); }
};

function renderClosed() {
  const box = $("cfg-closed"); box.textContent = "";
  WEEKDAYS.forEach((label, day) => {
    const b = document.createElement("button");
    b.className = "chip"; b.textContent = label;
    b.setAttribute("aria-pressed", closedDays.has(day) ? "true" : "false");
    b.onclick = () => { closedDays.has(day) ? closedDays.delete(day) : closedDays.add(day); renderClosed(); };
    box.append(b);
  });
}

async function loadConfig() {
  const data = await api("/admin/api/config");
  for (const key of ["business_name","open_time","close_time","slot_minutes","booking_days"])
    $("cfg-" + key).value = data.config[key] ?? "";
  closedDays = new Set(String(data.config.closed_weekdays || "").split(",")
    .filter(Boolean).map(Number));
  renderClosed();
}

$("cfg-save").onclick = async () => {
  const body = { closed_weekdays: [...closedDays].join(",") };
  for (const key of ["business_name","open_time","close_time","slot_minutes","booking_days"])
    body[key] = $("cfg-" + key).value;
  const data = await api("/admin/api/config", { method: "PUT", body: JSON.stringify(body) });
  if (data.ok) $("error").textContent = "تنظیمات ذخیره شد ✅";
};

$("logout").onclick = async () => {
  await fetch("/admin/logout", { method: "POST" }); location.reload();
};

loadBookings(); loadServices(); loadConfig();
</script></body></html>`;
}

// ---------- router ----------

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const db = env.DB;

    try {
      if (path === "/" && method === "GET") {
        const cfg = await getConfig(db);
        return html(bookingPage(cfg.business_name));
      }
      if (path === "/api/services" && method === "GET") return apiServices(db);
      if (path === "/api/dates" && method === "GET") return apiDates(db);
      if (path === "/api/slots" && method === "GET") return apiSlots(db, url);
      if (path === "/api/book" && method === "POST") return apiBook(db, request);

      if (path === "/admin" && method === "GET")
        return html(adminPage(await isAdmin(request, env)));
      if (path === "/admin/login" && method === "POST") return adminLogin(env, request);
      if (path === "/admin/logout" && method === "POST")
        return json({ ok: true }, 200, {
          "Set-Cookie": "nobatyar_admin=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0",
        });

      if (path.startsWith("/admin/api/")) {
        if (!(await isAdmin(request, env)))
          return json({ ok: false, error: "ابتدا وارد شوید." }, 401);
        if (path === "/admin/api/bookings" && method === "GET") return adminBookings(db);
        const cancel = path.match(/^\/admin\/api\/bookings\/(\d+)\/cancel$/);
        if (cancel && method === "POST") return adminCancel(db, Number(cancel[1]));
        if (path === "/admin/api/services" && method === "GET") {
          const { results } = await db
            .prepare("SELECT id, name, price_toman, duration_minutes, active FROM services ORDER BY id")
            .all();
          return json({ ok: true, services: results });
        }
        if (path === "/admin/api/services" && method === "POST") return adminCreateService(db, request);
        const svc = path.match(/^\/admin\/api\/services\/(\d+)$/);
        if (svc && method === "PUT") return adminUpdateService(db, Number(svc[1]), request);
        if (svc && method === "DELETE") return adminDeleteService(db, Number(svc[1]));
        if (path === "/admin/api/config" && method === "GET") return adminGetConfig(db);
        if (path === "/admin/api/config" && method === "PUT") return adminPutConfig(db, request);
      }

      return json({ ok: false, error: "پیدا نشد." }, 404);
    } catch (err) {
      return json({ ok: false, error: "خطای سرور. دوباره تلاش کنید." }, 500);
    }
  },
};
