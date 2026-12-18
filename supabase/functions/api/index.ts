// The board's server routes, in one Edge Function (was pocketbase/pb_hooks).
// Called as https://<project>.supabase.co/functions/v1/api/<route>.
//
// Public (no sign-in - each is a deliberate hole, so it sends only what it
// must, picked field by field):
//   GET  /availability?site=<code>          rooms + when they're busy, nothing else
//   GET  /availability/monday?site=<code>   the same, from the site's Monday board (temporary)
//   GET  /sherman/today                      today's Sherman room bookings, for a lobby screen (X-Link: a course-list link)
//   GET  /forms/public/<code>               one form's questions
//   POST /forms/public/<code>               one response, checked against the form
//   GET  /public/courses/upcoming           the staff course list (X-Link: <token>)
//   GET  /public/courses/open               the public course list: public tickets only, no staff code
// Signed in (Authorization: Bearer <the person's token>):
//   GET  /eventbrite/events?site=           upcoming events and sign-ups
//   GET  /eventbrite/events/<id>/attendees?site=
//   GET  /eventbrite/events/<id>/links?site=  its direct links, from its access codes
//   GET  /eventbrite/create-info?site=      admins and the site's editors
//   POST /eventbrite/upload-slot?site=
//   POST /eventbrite/create?site=           {dry: true} builds every call, sends none
//   POST /eventbrite/delete?site=           only drafts the board made
//   GET  /eventbrite/certificates?site=[&refresh=1]
//                                           admins and the site's editors: last 6 months' courses and who came
// Admins only (the Admin page, js/views/admin.js):
//   GET    /admin/users                     every account: name, email, role, sites
//   POST   /admin/users                     a new account, signed in with a password
//   PATCH  /admin/users/<id>                change one (email, password, role...)
//   DELETE /admin/users/<id>                delete one - never your own
//
// The function runs with the service key, past row-level security, so every
// route checks who's asking itself. Eventbrite tokens come from
// site_secrets and never leave the server.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.119.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
function serviceKey(): string {
  // New-style secret keys come as JSON ({"default": "sb_secret_..."}); fall
  // back to the legacy service role key.
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
    if (keys.default) return keys.default;
  } catch { /* not set */ }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
}
const db: SupabaseClient = createClient(SUPABASE_URL, serviceKey(), { auth: { persistSession: false } });

const EB = "https://www.eventbriteapi.com/v3";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-link, x-client-info",
  "Access-Control-Max-Age": "86400",
};

const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", ...extra } });

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

// Today in the UK, YYYY-MM-DD.
const londonToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());

/* ------------------------------------------------------------ who's asking */

type Person = { id: string; role: string; sites: string[]; name: string };

async function person(req: Request): Promise<Person> {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token || token.startsWith("sb_")) throw new HttpError(401, "Please sign in.");
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, "Please sign in.");
  const { data: p } = await db.from("profiles").select("id,role,sites,name").eq("id", data.user.id).maybeSingle();
  if (!p) throw new HttpError(401, "This account has no profile.");
  return p as Person;
}

const holds = (p: Person, site: string) => p.role === "admin" || (p.sites || []).includes(site);
const mayCreate = (p: Person, site: string) => p.role === "admin" || (p.role === "editor" && (p.sites || []).includes(site));

async function siteWithSecrets(id: string) {
  if (!id) return null;
  const { data } = await db.from("sites").select("*, site_secrets(*)").eq("id", id).maybeSingle();
  if (!data) return null;
  const s = Array.isArray(data.site_secrets) ? data.site_secrets[0] : data.site_secrets;
  return { ...data, token: s?.eventbrite_token || "", org: s?.eventbrite_org || "", staffCode: s?.eventbrite_staff_code || "",
    mondayToken: s?.monday_token || "", mondayBoard: s?.monday_board || "" };
}

/* ------------------------------------------------------------ Eventbrite */

async function ebGet(token: string, path: string, params: Record<string, string> = {}) {
  const u = new URL(EB + path);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
  const res = await fetch(u, { headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(20_000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Eventbrite ${res.status}: ${body.error_description || body.error || "HTTP " + res.status}`);
  return body;
}

// Eventbrite sometimes sends names as Python byte strings: b'Jo'.
const unmangle = (n: unknown) => typeof n === "string" ? n.replace(/b'([^']*)'/g, "$1").replace(/b"([^"]*)"/g, "$1").trim() : "";

async function orgOf(token: string, org: string) {
  if (org) return org;
  const orgs = (await ebGet(token, "/users/me/organizations/")).organizations || [];
  if (!orgs.length) throw new Error("This token has no organizations attached to it.");
  return orgs[0].id as string;
}

const NO_TOKEN = "This site has no Eventbrite account set up. A superuser can add its token in Supabase Studio (site_secrets).";

async function ebEvents(req: Request, url: URL) {
  const p = await person(req);
  const site = await siteWithSecrets(url.searchParams.get("site") || "");
  if (!site || !holds(p, site.id)) return json(404, { error: "No such site." });
  if (!site.token) return json(500, { error: NO_TOKEN });
  try {
    const org = await orgOf(site.token, site.org);
    const page = await ebGet(site.token, `/organizations/${org}/events/`, { order_by: "start_asc", status: "live", expand: "venue,ticket_classes" });
    const now = Date.now();
    const events = [];
    for (const ev of page.events || []) {
      const start = ev.start || {}, end = ev.end || {};
      const finishes = new Date(end.utc || start.utc).getTime();
      if (!isNaN(finishes) && finishes < now) continue;
      // Every ticket, hidden ones too (the user's call, 2026-12-02): staff and
      // direct-link bookings are sign-ups, and a course with only hidden
      // tickets would otherwise have no count at all.
      const classes = ev.ticket_classes || [];
      const sold = classes.reduce((n: number, t: any) => n + (t.quantity_sold || 0), 0);
      const allocated = classes.reduce((n: number, t: any) => n + (t.quantity_total || 0), 0);
      const venue = ev.venue || {}, address = venue.address || {};
      events.push({
        id: ev.id, name: ev.name?.text || "Untitled event", start: start.local || null, end: end.local || null,
        online: !!ev.online_event, venue: venue.name || address.localized_address_display || null, url: ev.url,
        // The link with the site's staff code, on every event (the user's call,
        // 2026-12-02): it shows any free staff tickets, and does no harm without.
        staffUrl: (site.staffCode && withDiscount(String(ev.url || ""), site.staffCode)) || null,
        capacity: ev.capacity ?? (allocated || null), signedUp: classes.length ? sold : null,
      });
    }
    return json(200, { events });
  } catch (err) {
    console.error("Eventbrite events lookup failed", String(err));
    return json(502, { error: String((err as Error).message || err) });
  }
}

// Everything Eventbrite holds on one attendee, as labelled columns in a
// fixed order, for the Attendees tab's Download CSV (the user's ask,
// 2026-12-10: "all the attendee info that's available"). Empty ones are left
// out here; the CSV keeps a column if anyone has a value in it. Ticket
// barcodes aren't included (they'd let someone in).
function attendeeFields(a: any): [string, string][] {
  const pr = a.profile || {}, ad = pr.addresses || {};
  const str = (v: unknown) => v === null || v === undefined ? "" : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v).trim();
  const addr = (x: any) => x ? [x.address_1, x.address_2, x.city, x.region, x.postal_code, x.country].map(str).filter(Boolean).join(", ") : "";
  const money = (c: any) => c?.display || (c?.major_value != null ? String(c.major_value) : "");
  const out: [string, string][] = [
    ["Ticket", str(a.ticket_class_name)],
    ["First name", unmangle(pr.first_name)], ["Last name", unmangle(pr.last_name)],
    ["Name", [pr.first_name, pr.last_name].filter(Boolean).join(" ") || unmangle(pr.name)],
    ["Email", str(pr.email)], ["Mobile", str(pr.cell_phone)], ["Work phone", str(pr.work_phone)], ["Home phone", str(pr.home_phone)],
    ["Job title", str(pr.job_title)], ["Company", str(pr.company)], ["Prefix", str(pr.prefix)], ["Suffix", str(pr.suffix)],
    ["Gender", str(pr.gender)], ["Age", str(pr.age)], ["Birth date", str(pr.birth_date)], ["Website", str(pr.website)], ["Blog", str(pr.blog)],
    ["Home address", addr(ad.home)], ["Work address", addr(ad.work)], ["Billing address", addr(ad.bill)], ["Shipping address", addr(ad.ship)],
    ["Status", str(a.status)], ["Checked in", str(!!a.checked_in)], ["Cancelled", str(!!a.cancelled)], ["Refunded", str(!!a.refunded)],
    ["Quantity", str(a.quantity)], ["Paid", money(a.costs?.gross)], ["Eventbrite fee", money(a.costs?.eventbrite_fee)],
    ["Payment fee", money(a.costs?.payment_fee)], ["Tax", money(a.costs?.tax)],
    ["Booked", str(a.created)], ["Last changed", str(a.changed)], ["Order", str(a.order_id)], ["Attendee ID", str(a.id)],
    ["Source", str(a.affiliate)], ["Team", str(a.team?.name)],
  ];
  // The booking questions (the course form's, and any added on Eventbrite),
  // kept even when left blank, so every question asked gets its column.
  const kept = out.filter(([, v]) => v !== "");
  for (const q of a.answers || []) {
    const v = Array.isArray(q.answer) ? q.answer.join(", ") : str(q.answer);
    kept.push([str(q.question) || "Question " + str(q.question_id), v]);
  }
  return kept;
}

async function ebAttendees(req: Request, url: URL, eventId: string) {
  const p = await person(req);
  const site = await siteWithSecrets(url.searchParams.get("site") || "");
  if (!site || !holds(p, site.id)) return json(404, { error: "No such site." });
  if (!site.token) return json(500, { error: NO_TOKEN });
  if (!/^[0-9]+$/.test(eventId)) return json(400, { error: "Invalid event id." });
  try {
    const out = [];
    let continuation = "";
    do {
      const page = await ebGet(site.token, `/events/${eventId}/attendees/`, continuation ? { continuation } : {});
      for (const a of page.attendees || []) {
        const pr = a.profile || {};
        const composed = [pr.first_name, pr.last_name].filter(Boolean).join(" ");
        out.push({
          id: a.id, name: composed || unmangle(pr.name) || "Unnamed", email: pr.email || null,
          ticket: a.ticket_class_name || null, status: a.status || null, checkedIn: !!a.checked_in, cancelled: !!a.cancelled,
          fields: attendeeFields(a),
        });
      }
      continuation = page.pagination?.has_more_items ? page.pagination.continuation : "";
    } while (continuation);
    return json(200, { attendees: out });
  } catch (err) {
    console.error("Eventbrite attendees lookup failed", String(err), eventId);
    return json(502, { error: String((err as Error).message || err) });
  }
}

// One event's direct links (the Tickets pop-up asks when the event is
// opened - the user's call, 2026-12-02: not for every event up front, as
// Eventbrite only lists codes one event at a time). Read live from the
// event's access codes, so a change made in Eventbrite shows at once: every
// access code but the site's staff code is a direct link to the tickets it
// shows. The staff code's link is already on the event (staffUrl).
async function ebLinks(req: Request, url: URL, eventId: string) {
  const p = await person(req);
  const site = await siteWithSecrets(url.searchParams.get("site") || "");
  if (!site || !holds(p, site.id)) return json(404, { error: "No such site." });
  if (!site.token) return json(500, { error: NO_TOKEN });
  if (!/^[0-9]+$/.test(eventId)) return json(400, { error: "Invalid event id." });
  try {
    const org = await orgOf(site.token, site.org);
    const ev = await ebGet(site.token, `/events/${eventId}/`, { expand: "ticket_classes" });
    const names = new Map<string, string>((ev.ticket_classes || []).map((t: any) => [String(t.id), String(t.name || "")]));
    const links: { ticket: string; url: string }[] = [];
    let page = 1, more = true;
    while (more && page <= 10) {
      const d = await ebGet(site.token, `/organizations/${org}/discounts/`, { scope: "event", event_id: eventId, page: String(page) });
      for (const x of d.discounts || []) {
        if (x.type !== "access" || !x.code || x.code === site.staffCode) continue;
        const ids: string[] = (x.ticket_class_ids || []).map(String);
        const ticket = ids.length ? ids.map((id) => names.get(id) || "A deleted ticket").join(", ") : "Every hidden ticket";
        const link = withDiscount(String(ev.url || ""), x.code);
        if (link) links.push({ ticket, url: link });
      }
      more = !!d.pagination?.has_more_items; page++;
    }
    links.sort((a, b) => a.ticket.localeCompare(b.ticket));
    return json(200, { links });
  } catch (err) {
    console.error("Eventbrite links lookup failed", String(err), eventId);
    return json(502, { error: String((err as Error).message || err) });
  }
}

/* ------------------------------------------------------------ certificates */

// Certificates on the Tickets page (js/views/eventbrite/certificates.js):
// every course of the last six months that has started, and who booked onto
// it, with their email - only the site's admins and editors may ask (they
// generate certificates, emailed to each attendee; the page never shows the
// emails). Cancelled and refunded bookings are left out. Certificate counts
// are cert_generated, read by the browser under row-level security.
// Kept for 15 minutes (one Eventbrite call per course); refresh=1 skips that.
const CERT_MONTHS = 6, CERT_TTL = 15 * 60_000;
async function ebCertificates(req: Request, url: URL) {
  const p = await person(req);
  const site = await siteWithSecrets(url.searchParams.get("site") || "");
  if (!site || !holds(p, site.id)) return json(404, { error: "No such site." });
  if (!mayCreate(p, site.id)) return json(403, { error: "Only admins and this site's editors can make certificates." });
  if (!site.token) return json(500, { error: NO_TOKEN });
  const key = "cert_attendees_" + site.id;
  if (url.searchParams.get("refresh") !== "1") {
    const { data: c } = await db.from("cache").select("value,expires").eq("key", key).maybeSingle();
    if (c && new Date(c.expires).getTime() > Date.now()) return json(200, c.value);
  }
  try {
    const org = await orgOf(site.token, site.org);
    const since = new Date(); since.setMonth(since.getMonth() - CERT_MONTHS);
    const now = Date.now(), courses: any[] = [];
    // Newest first, so paging stops at the first course older than that.
    let done = false;
    for (let page = 1; page <= 40 && !done; page++) {
      const d = await ebGet(site.token, `/organizations/${org}/events/`, { status: "all", time_filter: "all",
        order_by: "start_desc", page_size: "50", page: String(page) });
      for (const ev of d.events || []) {
        const start = new Date(ev.start?.utc || "").getTime();
        if (isNaN(start) || start > now) continue;                      // not started yet
        if (start < since.getTime()) { done = true; break; }
        if (ev.status === "draft" || ev.status === "canceled") continue;
        courses.push({ id: String(ev.id), name: ev.name?.text || "Untitled course", date: String(ev.start?.local || "").slice(0, 10) });
      }
      if (!d.pagination?.has_more_items) break;
    }
    // Attendees, a few courses at a time.
    const people: any[] = [];
    for (let i = 0; i < courses.length; i += 6) {
      await Promise.all(courses.slice(i, i + 6).map(async (c) => {
        let cont = "";
        do {
          const page = await ebGet(site.token, `/events/${c.id}/attendees/`, cont ? { continuation: cont } : {});
          for (const a of page.attendees || []) {
            if (a.cancelled || a.refunded) continue;
            const pr = a.profile || {};
            people.push({ id: String(a.id), event_id: c.id,
              name: [pr.first_name, pr.last_name].filter(Boolean).join(" ") || unmangle(pr.name) || "Unnamed",
              ticket: a.ticket_class_name || "", email: String(pr.email || "") });
          }
          cont = page.pagination?.has_more_items ? page.pagination.continuation : "";
        } while (cont);
      }));
    }
    const data = { updated: new Date().toISOString(), since: since.toISOString().slice(0, 10), courses, attendees: people };
    await db.from("cache").upsert({ key, value: data, expires: new Date(Date.now() + CERT_TTL).toISOString() });
    return json(200, data);
  } catch (err) {
    console.error("Certificates attendee lookup failed", String(err));
    return json(502, { error: String((err as Error).message || err) });
  }
}

async function ebCreateInfo(req: Request, url: URL) {
  const p = await person(req);
  const site = await siteWithSecrets(url.searchParams.get("site") || "");
  if (!site || !mayCreate(p, site.id)) return json(403, { error: "You can't create events for this site." });
  const { data } = await db.from("eb_images").select("key").eq("site", site.id);
  const images: Record<string, boolean> = {};
  for (const r of data || []) images[r.key] = true;
  return json(200, { ready: !!site.token, images });
}

async function ebUploadSlot(req: Request, url: URL) {
  const p = await person(req);
  const site = await siteWithSecrets(url.searchParams.get("site") || "");
  if (!site || !mayCreate(p, site.id)) return json(403, { error: "You can't create events for this site." });
  if (!site.token) return json(400, { error: "This site has no Eventbrite account set up." });
  const res = await fetch(EB + "/media/upload/?type=image-event-logo", { headers: { Authorization: "Bearer " + site.token } });
  const s = await res.json().catch(() => ({}));
  if (!res.ok) return json(502, { error: `Eventbrite ${res.status}: ${s.error_description || s.error || ""}` });
  return json(200, { upload_url: s.upload_url, upload_data: s.upload_data || {},
    file_parameter_name: s.file_parameter_name || "file", upload_token: s.upload_token });
}

// The fixed course "template": every course gets these settings, and each
// ticket's behaviour comes from its KIND, decided here. The browser sends
// each ticket's kind, name, places and price; the name is only a label -
// whether it's paid, hidden, which code shows it and which questions it
// asks all follow the kind (the user's call, 2026-11-30).
//   public - paid, anyone can book
//   staff  - free, hidden, shown by the site's staff access code
//   link   - hidden, paid or free (price 0), shown by its own code: the
//            course's direct link carries it (?discount=)
const CATEGORY_ID = "107", FORMAT_ID = "9", MAX_PER_ORDER = 1, TICKET_NAME_MAX = 50;
type Kind = "public" | "staff" | "link";
const KINDS: Record<Kind, { hidden: boolean; paid: "yes" | "no" | "either" }> = {
  public: { hidden: false, paid: "yes" },
  staff: { hidden: true, paid: "no" },
  link: { hidden: true, paid: "either" },
};
const ALL_KINDS: Kind[] = ["public", "staff", "link"];
const QUESTIONS: { q: string; type: string; req: boolean; for: Kind[]; choices?: string[] }[] = [
  { q: "Dietary requirements", type: "text", req: false, for: ALL_KINDS },
  { q: "Access requirements", type: "text", req: false, for: ALL_KINDS },
  { q: "Department or ward", type: "text", req: true, for: ["staff"] },
  { q: "How did you hear about this course?", type: "radio", req: false, for: ["public", "link"],
    choices: ["Colleague", "Email", "Social media", "Website", "Other"] },
];
// Eventbrite's built-in questions: [canned type, label, kinds (all if absent)].
const STANDARD: [string, string, Kind[]?][] = [["job_title", "Job title"], ["company", "Organisation", ["public", "link"]], ["cell_phone", "Mobile phone"]];
// Access codes nobody could guess: 12 characters, no look-alikes (as the staff code).
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function newCode() {
  const b = crypto.getRandomValues(new Uint32Array(12));   // 32 bits each, so % 31 is as good as even
  return Array.from(b, (x) => CODE_CHARS[x % CODE_CHARS.length]).join("");
}
const withDiscount = (url: string, code: string) => {
  try { const u = new URL(url); u.searchParams.set("discount", code); return u.toString(); } catch { return ""; }
};

async function ebCreate(req: Request, url: URL) {
  const who = await person(req);
  const site = await siteWithSecrets(url.searchParams.get("site") || "");
  if (!site || !mayCreate(who, site.id)) return json(403, { error: "You can't create events for this site." });
  const p = await req.json().catch(() => ({})) as any;
  const dry = !!p.dry;
  if (!site.token && !dry) return json(400, { error: NO_TOKEN });

  const esc = (s: unknown) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
  const title = String(p.title || "").trim();
  const online = p.loc === "online";
  const venues = Array.isArray(site.eventbrite_venues) ? site.eventbrite_venues : [];
  const venueIds = new Set(venues.filter((v: any) => v && v.id).map((v: any) => String(v.id)));
  const dates: any[] = Array.isArray(p.dates) ? p.dates : [];
  // Everything but the label comes from the kind; an unknown kind is dropped.
  const tickets: { id: string; kind: Kind; name: string; paid: boolean; hidden: boolean; places: number; price: number }[] = [];
  const bad: string[] = [];
  for (const t of (Array.isArray(p.tickets) ? p.tickets : []).slice(0, 20)) {
    const kind = t?.kind as Kind, def = KINDS[kind];
    if (!def || !Object.hasOwn(KINDS, kind)) continue;
    const name = String(t.name || "").replace(/\s+/g, " ").trim();
    const price = def.paid === "no" ? 0 : Math.round((Number(t.price) || 0) * 100) / 100;
    tickets.push({ id: "t" + (tickets.length + 1), kind, name, hidden: def.hidden, paid: price > 0, price,
      places: Math.floor(Number(t.places) || 0) });
  }
  if (!title || title.length > 75) bad.push("a title (up to 75 characters)");
  if (String(p.summary || "").length > 140) bad.push("a summary of up to 140 characters");
  if (!dates.length || dates.length > 20) bad.push("1 to 20 dates");
  if (!tickets.length) bad.push("at least one ticket");
  const names = new Set<string>();
  tickets.forEach((t, i) => {
    const label = t.name || "ticket " + (i + 1);
    if (!t.name || t.name.length > TICKET_NAME_MAX) bad.push(`a name of up to ${TICKET_NAME_MAX} characters for ticket ${i + 1}`);
    else if (names.has(t.name.toLowerCase())) bad.push("a different name for each ticket (" + t.name + " is used twice)");
    names.add(t.name.toLowerCase());
    if (t.places < 1 || t.places > 10000) bad.push("places for " + label);
    if (KINDS[t.kind].paid === "yes" && !(t.price > 0)) bad.push("a price for " + label);
    if (t.price < 0 || t.price > 10000) bad.push("a price from £0 to £10,000 for " + label);
  });
  dates.forEach((d, i) => {
    if (!UTC.test(d.start_utc || "") || !UTC.test(d.end_utc || "") || !UTC.test(d.sales_end_utc || "") || d.end_utc <= d.start_utc)
      bad.push("a start and end for date " + (i + 1));
    if (!online && !venueIds.has(String(d.venue || ""))) bad.push("one of this site's venues for date " + (i + 1));
  });
  if (bad.length) return json(400, { error: "Needs " + bad.join(", ") + "." });

  // Every Eventbrite call goes through here; a dry run builds it and stops.
  async function call(method: string, path: string, body?: unknown): Promise<{ ok: boolean; data: any }> {
    if (dry) return { ok: true, data: { id: "NEW" } };
    const headers: Record<string, string> = { Authorization: "Bearer " + site!.token };
    if (body !== undefined) headers["Content-Type"] = "application/json";   // never on a GET (Eventbrite then ignores the query)
    try {
      const res = await fetch(EB + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
                                           signal: AbortSignal.timeout(60_000) });
      const b = await res.json().catch(() => ({}));
      if (res.ok) return { ok: true, data: b };
      return { ok: false, data: (`HTTP ${res.status} ${b.error || ""}: ${b.error_description || ""}`).trim() };
    } catch (err) { return { ok: false, data: String(err) }; }
  }
  const mark = (ok: boolean) => dry ? "plan" : ok ? "ok" : "fail";

  let org = site.org;
  if (!org && !dry) {
    const r = await call("GET", "/users/me/organizations/");
    org = r.ok && r.data.organizations?.length ? r.data.organizations[0].id : "";
    if (!org) return json(502, { error: "Couldn't find this site's Eventbrite organisation." });
  }

  // The image: a library one already on Eventbrite is reused; otherwise
  // the browser has uploaded it to Eventbrite's storage, and we register
  // it with a centred 2:1 crop.
  const pre: { step: string; status: string; detail: string }[] = [];
  let imageId = "";
  const img = p.image || {};
  if (img.key) {
    const { data } = await db.from("eb_images").select("media_id").eq("site", site.id).eq("key", String(img.key)).maybeSingle();
    if (data) {
      imageId = data.media_id;
      pre.push({ step: "Image", status: dry ? "plan" : "ok", detail: "Already on Eventbrite, reused (id " + imageId + ")" });
    }
  }
  if (!imageId && (img.upload_token || dry)) {
    const w = Math.floor(Number(img.w) || 0), h = Math.floor(Number(img.h) || 0);
    const body: any = { upload_token: String(img.upload_token || "(the browser's upload)") };
    if (w && h) {
      const ch = Math.min(h, Math.floor(w / 2)), cw = ch * 2;
      body.crop_mask = { top_left: { x: Math.floor((w - cw) / 2), y: Math.floor((h - ch) / 2) }, width: cw, height: ch };
    }
    const r = await call("POST", "/media/upload/", body);
    if (r.ok && !dry) {
      imageId = String(r.data.id || "");
      if (img.key && imageId) await db.from("eb_images").upsert({ site: site.id, key: String(img.key), media_id: imageId }, { onConflict: "site,key", ignoreDuplicates: true });
    }
    pre.push({ step: "Image", status: mark(r.ok), detail: dry
      ? "Would upload " + (img.name || "the chosen image") + " once and crop it to 2:1" + (img.key ? ", then reuse it next time" : "")
      : r.ok ? "Uploaded and cropped to 2:1 (id " + imageId + ")" : "Registering the upload: " + r.data });
  }
  if (!imageId && !dry && !pre.length) pre.push({ step: "Image", status: "skip", detail: "No image was sent" });

  const results = [];
  const places = tickets.reduce((s, t) => s + t.places, 0);
  const organizer = site.eventbrite_organizer || "";
  for (const [n, d] of dates.entries()) {
    const steps: { step: string; status: string; detail: string }[] = [];
    const log = (step: string, status: string, detail = "") => steps.push({ step, status, detail });
    const ev: any = { name: { html: esc(title) }, summary: String(p.summary || ""),
      start: { timezone: "Europe/London", utc: d.start_utc }, end: { timezone: "Europe/London", utc: d.end_utc },
      currency: "GBP", online_event: online, listed: true, shareable: true, capacity: places,
      show_remaining: true, hide_end_date: false, category_id: CATEGORY_ID, format_id: FORMAT_ID };
    if (!online) ev.venue_id = String(d.venue);
    if (organizer) ev.organizer_id = organizer;
    const made = await call("POST", `/organizations/${org}/events/`, { event: ev });
    if (!made.ok) { log("Create draft event", "fail", made.data); results.push({ date: n + 1, steps }); continue; }
    const eid = String(made.data.id);
    if (!dry) await db.from("eb_created").insert({ site: site.id, event_id: eid, title, start: d.start_utc, created_by: who.id });
    log("Create draft event", mark(true), "Title, summary, dates, UK time, " + (online ? "online" : "venue") +
      ", category, format, capacity " + places + (organizer ? ", the site's organiser profile" : ", the account's default organiser"));

    let html = String(p.about || "").split("\n").filter((l) => l.trim()).map((l) => "<p>" + esc(l) + "</p>").join("");
    if (d.daily) html = "<p><strong>" + esc(d.daily) + "</strong></p>" + html;
    if (html) {
      const r = await call("POST", `/events/${eid}/structured_content/1/`,
        { modules: [{ type: "text", data: { body: { type: "text", text: html, alignment: "left" } } }], publish: true, purpose: "listing" });
      log("Description", mark(r.ok), r.ok ? "About this course" + (d.daily ? " and daily times" : "") : r.data);
    } else log("Description", "skip", "About this course was empty");

    if (imageId || (dry && (img.key || img.upload_token || img.name))) {
      const r = await call("POST", `/events/${eid}/`, { event: { logo_id: imageId || "IMAGE" } });
      log("Main image", mark(r.ok), r.ok ? "Set as the event's image" : r.data);
    }

    const tc: Record<string, string> = {};
    const codes: { ticket: string; code: string }[] = [];
    for (const t of tickets) {
      const body: any = { name: t.name, quantity_total: t.places, minimum_quantity: 1, maximum_quantity: MAX_PER_ORDER,
        hidden: t.hidden, sales_end: d.sales_end_utc };
      if (t.paid) { body.cost = "GBP," + Math.round(t.price * 100); body.include_fee = false; } else body.free = true;
      const r = await call("POST", `/events/${eid}/ticket_classes/`, { ticket_class: body });
      if (r.ok) tc[t.id] = String(r.data.id);
      log("Ticket: " + t.name, mark(r.ok), r.ok ? (t.paid ? "£" + t.price : "Free") + ", " + t.places + " places" +
        ({ public: "", staff: ", hidden, shown by the staff code", link: ", hidden, shown by its direct link" })[t.kind] + ", max " + MAX_PER_ORDER + " per order, sales close a day before" : r.data);
    }

    // One access code per site, the same on every course, revealing every
    // staff ticket (not link tickets - each of those has its own, below).
    const staff = tickets.filter((t) => t.kind === "staff" && tc[t.id]);
    if (staff.length && !site.staffCode) log("Staff access code", "fail", "This site has no staff code - a superuser can set one in Supabase Studio (site_secrets)");
    else if (staff.length) {
      const r = await call("POST", `/organizations/${org}/discounts/`,
        { discount: { type: "access", code: site.staffCode, event_id: eid, ticket_class_ids: staff.map((t) => tc[t.id]),
          quantity_available: staff.reduce((s, t) => s + t.places, 0) } });
      log("Staff access code", mark(r.ok), r.ok ? site.staffCode + " reveals " + staff.map((t) => t.name).join(", ") : r.data);
      if (r.ok && !dry) codes.push({ ticket: "GSTT staff", code: site.staffCode });
    }

    // Each link-only ticket: its own new code, and the direct link that
    // carries it. Nothing is kept: the Tickets pop-up reads the codes back
    // from Eventbrite (ebLinks).
    const eventUrl = String(made.data.url || "") || "https://www.eventbrite.co.uk/e/" + eid;
    for (const t of tickets.filter((t) => t.kind === "link" && tc[t.id])) {
      const code = newCode();
      const r = await call("POST", `/organizations/${org}/discounts/`,
        { discount: { type: "access", code, event_id: eid, ticket_class_ids: [tc[t.id]], quantity_available: t.places } });
      const link = dry ? "" : withDiscount(eventUrl, code);
      if (r.ok && !dry) codes.push({ ticket: t.name, code, link });
      log("Direct link: " + t.name, mark(r.ok), r.ok
        ? (dry ? "A new access code just for this ticket, and a link that carries it" : link) : r.data);
    }

    const s = await call("POST", `/events/${eid}/ticket_buyer_settings/`, { ticket_buyer_settings: { survey_respondent: "attendee" } });
    log("Collect details for each attendee", mark(s.ok), s.ok ? "" : s.data);

    // Questions go to tickets by kind (only tickets Eventbrite made).
    const ofKinds = (kinds: Kind[]) => tickets.filter((t) => kinds.includes(t.kind) && tc[t.id]);
    for (const q of QUESTIONS) {
      const these = ofKinds(q.for);
      if (!these.length) continue;
      const body: any = { question: { question: { html: esc(q.q) }, type: q.type, required: q.req, respondent: "attendee",
        ticket_classes: these.map((t) => ({ id: tc[t.id] })) } };
      if (q.choices) body.question.choices = q.choices.map((c) => ({ answer: { html: c } }));
      const r = await call("POST", `/events/${eid}/questions/`, body);
      log("Question: " + q.q, mark(r.ok), r.ok ? "Asked for " + these.map((t) => t.name).join(", ") : r.data);
    }
    for (const [canned, label, kinds] of STANDARD) {
      const these = kinds ? ofKinds(kinds) : null;
      if (these && !these.length) continue;                   // none of its kinds on this course
      const q: any = { question: { html: label }, type: "text", respondent: "attendee", required: false, canned_type: canned };
      if (these) q.ticket_classes = these.map((t) => ({ id: tc[t.id] }));
      const r = await call("POST", `/events/${eid}/canned_questions/`, { question: q });
      log("Standard question: " + label, mark(r.ok), r.ok
        ? (these ? "Asked for " + these.map((t) => t.name).join(", ") : "Asked of each attendee")
        : r.data);
    }
    log("Refund policy (7 days)", "manual", "No API for this - set it by hand in Eventbrite");
    log("Waitlist", "manual", "No API for this - set it by hand in Eventbrite");
    results.push({ date: n + 1, event_id: dry ? "" : eid, link: dry ? "" : "https://www.eventbrite.co.uk/myevent?eid=" + eid, codes, steps });
  }
  return json(200, { dry, image: pre, courses: results });
}

async function ebDelete(req: Request, url: URL) {
  const p = await person(req);
  const site = await siteWithSecrets(url.searchParams.get("site") || "");
  if (!site || !mayCreate(p, site.id)) return json(403, { error: "You can't change events for this site." });
  const body = await req.json().catch(() => ({})) as any;
  const ids = (Array.isArray(body.ids) ? body.ids : []).map(String).filter((x: string) => /^[0-9]+$/.test(x)).slice(0, 50);
  const out = [];
  for (const eid of ids) {
    const { data: rec } = await db.from("eb_created").select("id").eq("site", site.id).eq("event_id", eid).maybeSingle();
    if (!rec) { out.push({ id: eid, ok: false, detail: "Not made by the board here, so not deleted" }); continue; }
    const res = await fetch(`${EB}/events/${eid}/`, { method: "DELETE", headers: { Authorization: "Bearer " + site.token },
                                                      signal: AbortSignal.timeout(30_000) });
    if (res.ok) await db.from("eb_created").delete().eq("id", rec.id);
    out.push({ id: eid, ok: res.ok, detail: res.ok ? "" : "HTTP " + res.status });
  }
  return json(200, { deleted: out });
}

/* ------------------------------------------------------------ admin: accounts */

// Accounts are auth.users (email, password) + public.profiles (name, role,
// sites, home site). Admins manage both from the board's Admin page; nobody
// else gets anything here. An admin can't take away their own admin role or
// delete their own account, so there's always an admin left (was
// pb_hooks/users.pb.js). Studio can still do anything.
const ACCOUNT_FIELDS = "id,email,name,role,sites,home_site";
const ROLES = ["admin", "editor", "viewer"];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function admin(req: Request): Promise<Person> {
  const p = await person(req);
  if (p.role !== "admin") throw new HttpError(403, "Only admins can manage accounts.");
  return p;
}

// Checks what was sent and returns the profile fields to save. `fresh` is
// a new account: name, email and password are then required.
async function accountFields(b: any, fresh: boolean) {
  const out: Record<string, unknown> = {};
  if (fresh || b.name !== undefined) {
    const name = String(b.name || "").trim();
    if (!name || name.length > 100) throw new HttpError(400, "Name: give a name of up to 100 characters.");
    out.name = name;
  }
  if (fresh || b.email !== undefined) {
    const email = String(b.email || "").trim().toLowerCase();
    if (!EMAIL.test(email) || email.length > 254) throw new HttpError(400, "Email: that doesn't look like an email address.");
    out.email = email;
  }
  if (fresh || (b.password !== undefined && b.password !== "")) {
    const pw = String(b.password || "");
    if (pw.length < 8 || pw.length > 72) throw new HttpError(400, "Password: use 8 to 72 characters.");
  }
  if (b.role !== undefined) {
    if (!ROLES.includes(b.role)) throw new HttpError(400, "Role: pick admin, editor or viewer.");
    out.role = b.role;
  }
  const { data: sites } = await db.from("sites").select("id");
  const known = new Set((sites || []).map((s) => s.id));
  if (b.sites !== undefined) {
    if (!Array.isArray(b.sites) || b.sites.some((s: unknown) => !known.has(String(s)))) throw new HttpError(400, "Sites: one of those sites doesn't exist.");
    out.sites = [...new Set(b.sites.map(String))];
  }
  if (b.home_site !== undefined) {
    const h = String(b.home_site || "");
    if (h && !known.has(h)) throw new HttpError(400, "Staff page: that site doesn't exist.");
    out.home_site = h || null;
  }
  if (out.role === "admin") out.sites = [];   // admins hold every site
  return out;
}

// Supabase's own errors, in the board's words.
function authProblem(err: { message?: string; status?: number } | null): never {
  const m = err?.message || "";
  if (/already (been )?registered|already exists/i.test(m)) throw new HttpError(400, "Email: there's already an account with that email.");
  if (/password/i.test(m)) throw new HttpError(400, "Password: " + m);
  console.error("Account change failed", m);
  throw new HttpError(500, "Couldn't save the account - please try again.");
}

async function adminUsers(req: Request) {
  await admin(req);
  const { data, error } = await db.from("profiles").select(ACCOUNT_FIELDS).order("name");
  if (error) { console.error("Listing accounts failed", error.message); return json(500, { error: "Couldn't load the accounts." }); }
  return json(200, { items: data });
}

async function adminCreate(req: Request) {
  await admin(req);
  const b = await req.json().catch(() => ({})) as any;
  const fields = await accountFields(b, true);
  const { data, error } = await db.auth.admin.createUser({
    email: fields.email as string, password: String(b.password), email_confirm: true, user_metadata: { name: fields.name },
  });
  if (error || !data.user) authProblem(error);
  // The new-account trigger made a viewer profile; now give it the rest.
  const { data: p, error: e2 } = await db.from("profiles").update(fields).eq("id", data.user!.id).select(ACCOUNT_FIELDS).single();
  if (e2) { console.error("Setting up a new profile failed", e2.message); return json(500, { error: "The account was made, but its details didn't save. Open it and save again." }); }
  return json(200, p);
}

async function adminUpdate(req: Request, id: string) {
  const me = await admin(req);
  const b = await req.json().catch(() => ({})) as any;
  const { data: old } = await db.from("profiles").select(ACCOUNT_FIELDS).eq("id", id).maybeSingle();
  if (!old) return json(404, { error: "No such account." });
  const fields = await accountFields(b, false);
  if (id === me.id && fields.role !== undefined && fields.role !== "admin") {
    return json(400, { error: "You can't remove your own admin role. Ask another admin." });
  }
  const auth: Record<string, unknown> = {};
  if (fields.email !== undefined && fields.email !== old.email) auth.email = fields.email;
  if (b.password) auth.password = String(b.password);
  if (fields.name !== undefined) auth.user_metadata = { name: fields.name };
  if (auth.email) auth.email_confirm = true;
  if (Object.keys(auth).length) {
    const { error } = await db.auth.admin.updateUserById(id, auth);
    if (error) authProblem(error);
  }
  const { data: p, error } = await db.from("profiles").update(fields).eq("id", id).select(ACCOUNT_FIELDS).single();
  if (error) { console.error("Saving a profile failed", error.message); return json(500, { error: "Couldn't save the account - please try again." }); }
  return json(200, p);
}

async function adminDelete(req: Request, id: string) {
  const me = await admin(req);
  if (id === me.id) return json(400, { error: "You can't delete your own account. Ask another admin." });
  const { data: old } = await db.from("profiles").select("id").eq("id", id).maybeSingle();
  if (!old) return json(404, { error: "No such account." });
  // Deleting the sign-in deletes the profile, their leave and prefs; a
  // trigger takes them off sessions, and their notes keep their name.
  const { error } = await db.auth.admin.deleteUser(id);
  if (error) authProblem(error);
  return json(200, { ok: true });
}

/* ------------------------------------------------------------ public: availability */

// A site's rooms and when they're booked - room, date, start, end and
// nothing else. Window: 8 weeks back to 31 March at the end of next
// financial year (the page works the same out; keep them in step).
async function availability(url: URL) {
  const code = (url.searchParams.get("site") || "").trim().toLowerCase();
  const q = db.from("sites").select("id,name,full_name,colour,logo");
  const { data: site } = await (code ? q.eq("code", code) : q.order("sort").limit(1)).maybeSingle();
  if (!site) return json(404, { error: "No such site." });
  const { data: rooms } = await db.from("rooms").select("name").eq("site", site.id).order("sort");
  const today = londonToday();
  const [y, m] = today.split("-").map(Number);
  const fy = m >= 4 ? y : y - 1;
  const from = new Date(Date.now() - 63 * 86400000).toISOString().slice(0, 10);
  const to = `${fy + 2}-03-31`;
  const { data: sessions, error } = await db.from("sessions").select("room,date,start,end")
    .eq("site", site.id).gte("date", from).lte("date", to);
  if (error) { console.error("Public availability lookup failed", error.message); return json(500, { error: "Could not load availability." }); }
  const busy = (sessions || []).filter((s) => s.room && s.date && s.start && s.end)
    .map((s) => ({ room: s.room, date: s.date, start: s.start, end: s.end }));
  return json(200, {
    site: { name: site.name, full_name: site.full_name, colour: site.colour, logo: site.logo },
    rooms: (rooms || []).map((r) => r.name), busy,
  });
}

/* Room availability from Monday (temporary, the user's call, 2026-12-09:
   SaIL pilots without the board's own rooms). The same answer as
   /availability - rooms, and room/date/start/end only - read from the
   site's Monday facilities board (site_secrets.monday_token and
   monday_board): each course's dates (its subitems) with their Delivery
   dates and SaIL Rooms, every group but CANCELLED. Monday has no times, so
   each day is booked 08:00-18:00. Kept for 5 minutes, so visits don't each
   cost Monday calls. Remove with the migration's columns when done. */
const MONDAY = "https://api.monday.com/v2";
// The rooms the page shows, of the board's SaIL Rooms (the user's call,
// 2026-12-09), top to bottom in this order (2026-12-10); the rest are left
// out entirely.
const MONDAY_ROOMS = ["HF", "Seminar", "Ward", "Sherman HF", "Sherman Studio"];
const MONDAY_TTL = 5 * 60_000;
async function monday(token: string, query: string, variables: Record<string, unknown> = {}) {
  const res = await fetch(MONDAY, { method: "POST", signal: AbortSignal.timeout(20_000),
    headers: { Authorization: token, "Content-Type": "application/json" }, body: JSON.stringify({ query, variables }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.errors?.length || body.error_message) {
    throw new Error("Monday " + res.status + ": " + (body.errors?.[0]?.message || body.error_message || "HTTP " + res.status));
  }
  return body.data;
}
// A dropdown or status column's labels, in their order, from its settings.
function labelsOf(col: any): string[] {
  let st: any = col?.settings;
  if (!st && col?.settings_str) { try { st = JSON.parse(col.settings_str); } catch { st = null; } }
  const raw = st?.labels;
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? Object.values(raw) : [];
  return list.filter((l: any) => l && !l.is_deactivated && !l.deactivated)
    .map((l: any) => String(typeof l === "string" ? l : l.name ?? l.label ?? "").trim()).filter(Boolean);
}

async function availabilityMonday(url: URL) {
  const code = (url.searchParams.get("site") || "").trim().toLowerCase();
  const { data: s } = await db.from("sites").select("id").eq("code", code).maybeSingle();
  const site = s ? await siteWithSecrets(s.id) : null;
  if (!site) return json(404, { error: "No such site." });
  if (!site.mondayToken || !/^[0-9]+$/.test(site.mondayBoard)) return json(503, { error: "This site's Monday board isn't set up." });
  const key = "monday_availability_" + site.id;
  const { data: cached } = await db.from("cache").select("value,expires").eq("key", key).maybeSingle();
  if (cached && new Date(cached.expires).getTime() > Date.now()) return json(200, cached.value);

  try {
    // The courses (and which group each is in) with their dates; then the
    // dates board's SaIL Rooms column, for every room in its order.
    const FIELDS = `cursor items { group { title } subitems { board { id } column_values(ids: ["timeline", "dropdown"]) { id text } } }`;
    const first = await monday(site.mondayToken,
      `query ($b: [ID!]) { boards(ids: $b) { items_page(limit: 200) { ${FIELDS} } } }`, { b: [site.mondayBoard] });
    let page = first.boards?.[0]?.items_page;
    if (!page) throw new Error("Monday board not found");
    const items: any[] = [...(page.items || [])];
    for (let n = 0; page.cursor && n < 20; n++) {
      page = (await monday(site.mondayToken, `query ($c: String!) { next_items_page(limit: 200, cursor: $c) { ${FIELDS} } }`, { c: page.cursor })).next_items_page;
      items.push(...(page.items || []));
    }
    const subBoard = items.flatMap((i) => i.subitems || []).find((x) => x.board?.id)?.board?.id;
    let rooms: string[] = [];
    if (subBoard) {
      const d = await monday(site.mondayToken, `query ($b: [ID!]) { boards(ids: $b) { columns(ids: ["dropdown"]) { settings_str } } }`, { b: [subBoard] });
      rooms = labelsOf(d.boards?.[0]?.columns?.[0]).filter((r) => MONDAY_ROOMS.includes(r));
    }

    // The same window as /availability: 8 weeks back to 31 March at the end
    // of next financial year.
    const today = londonToday();
    const [y, m] = today.split("-").map(Number);
    const fy = m >= 4 ? y : y - 1;
    const from = new Date(Date.now() - 63 * 86400000).toISOString().slice(0, 10);
    const to = `${fy + 2}-03-31`;
    const busy: { room: string; date: string; start: string; end: string }[] = [];
    const seen = new Set<string>();
    for (const item of items) {
      if (/cancel/i.test(item.group?.title || "")) continue;
      for (const sub of item.subitems || []) {
        const val = (id: string) => String((sub.column_values || []).find((c: any) => c.id === id)?.text || "");
        const dates = val("timeline").match(/\d{4}-\d{2}-\d{2}/g) || [];
        const used = val("dropdown").split(",").map((r) => r.trim()).filter(Boolean);
        if (!dates.length || !used.length) continue;
        const start = dates[0], end = dates[dates.length - 1];
        for (let d = new Date(start + "T12:00:00Z"); d.toISOString().slice(0, 10) <= end; d = new Date(d.getTime() + 86400000)) {
          const iso = d.toISOString().slice(0, 10);
          if (iso < from || iso > to) continue;
          for (const room of used) {
            if (!MONDAY_ROOMS.includes(room)) continue;
            if (!rooms.includes(room)) rooms.push(room);
            const k = room + "|" + iso;
            if (seen.has(k)) continue;
            seen.add(k);
            busy.push({ room, date: iso, start: "08:00", end: "18:00" });
          }
        }
      }
    }
    rooms.sort((a, b) => MONDAY_ROOMS.indexOf(a) - MONDAY_ROOMS.indexOf(b));
    const data = { site: { name: site.name, full_name: site.full_name, colour: site.colour, logo: site.logo }, rooms, busy };
    await db.from("cache").upsert({ key, value: data, expires: new Date(Date.now() + MONDAY_TTL).toISOString() });
    return json(200, data);
  } catch (err) {
    console.error("Monday availability failed", String(err));
    return json(502, { error: "Could not load room availability from Monday just now." });
  }
}

/* Today's bookings in the Sherman Education Centre, for a 16:9 lobby screen
   (public/sherman/; a draft, the user's ask, 2026-12-10). Read from the
   Room Bookings 2026 and 2027 boards in Monday's Sherman workspace with
   SaIL's Monday token: each booking (an item in the Events group - not
   "Form input for review" or Cancelled) and its dates (subitems: Delivery,
   Rooms, Start, Finish, Slot). Needs a secret link like the staff course
   list's (the user's call, 2026-12-10: so the bookings can't be read by
   anyone who finds the page in this public repo), and sends only the
   title, rooms and times of today's sessions. Kept 2 minutes. */
const SHERMAN_BOARDS = ["1900498685", "5095341250"];
const SHERMAN_TTL = 2 * 60_000;
const hhmm = (t: string) => {   // "09:00 AM" -> "09:00"
  const m = String(t || "").match(/^(\d{1,2}):(\d{2})\s*([AP]M)?$/i);
  if (!m) return "";
  let h = Number(m[1]) % 12;
  if (!m[3]) h = Number(m[1]);
  else if (m[3].toUpperCase() === "PM") h += 12;
  // Nothing runs before 6am: "12:30 AM" is a lunchtime start typed as AM.
  if (h < 6) h += 12;
  return String(h).padStart(2, "0") + ":" + m[2];
};
async function shermanToday(req: Request) {
  if (!(await validLink(req))) return json(404, { error: "This link isn't valid. Ask for a new one." });
  const today = londonToday();
  const key = "sherman_today_" + today;
  const { data: cached } = await db.from("cache").select("value,expires").eq("key", key).maybeSingle();
  if (cached && new Date(cached.expires).getTime() > Date.now()) return json(200, cached.value);
  const { data: s } = await db.from("sites").select("id").eq("code", "sail").maybeSingle();
  const site = s ? await siteWithSecrets(s.id) : null;
  if (!site?.mondayToken) return json(503, { error: "The Monday connection isn't set up." });
  try {
    const FIELDS = `cursor items { name group { title } subitems { name column_values(ids: ["timeline", "dropdown", "hour3", "hour_1", "status"]) { id text } } }`;
    const items: any[] = [];
    for (const board of SHERMAN_BOARDS) {
      let page = (await monday(site.mondayToken, `query ($b: [ID!]) { boards(ids: $b) { items_page(limit: 200) { ${FIELDS} } } }`, { b: [board] })).boards?.[0]?.items_page;
      for (let n = 0; page; n++) {
        items.push(...(page.items || []));
        if (!page.cursor || n >= 20) break;
        page = (await monday(site.mondayToken, `query ($c: String!) { next_items_page(limit: 200, cursor: $c) { ${FIELDS} } }`, { c: page.cursor })).next_items_page;
      }
    }
    const events: { title: string; rooms: string[]; start: string; end: string; slot: string }[] = [];
    for (const item of items) {
      if (!/^events$/i.test((item.group?.title || "").trim())) continue;
      for (const sub of item.subitems || []) {
        const val = (id: string) => String((sub.column_values || []).find((c: any) => c.id === id)?.text || "");
        const dates = val("timeline").match(/\d{4}-\d{2}-\d{2}/g) || [];
        if (!dates.length || today < dates[0] || today > dates[dates.length - 1]) continue;
        events.push({
          title: String(item.name || sub.name || "").trim(),
          rooms: val("dropdown").split(",").map((r) => r.trim()).filter(Boolean),
          start: hhmm(val("hour3")), end: hhmm(val("hour_1")), slot: val("status"),
        });
      }
    }
    events.sort((a, b) => (a.start || "99").localeCompare(b.start || "99") || a.title.localeCompare(b.title));
    const data = { date: today, updated: new Date().toISOString(), events };
    await db.from("cache").upsert({ key, value: data, expires: new Date(Date.now() + SHERMAN_TTL).toISOString() });
    return json(200, data);
  } catch (err) {
    console.error("Sherman today failed", String(err));
    return json(502, { error: "Could not load today's bookings from Monday just now." });
  }
}

/* ------------------------------------------------------------ public: forms */

async function formByCode(code: string) {
  if (code.length < 16 || !/^[a-z0-9]+$/.test(code)) return null;
  const { data } = await db.from("forms").select("id,title,open,closes,settings,questions").eq("code", code).maybeSingle();
  return data;
}
const isOpen = (f: any) => f.open && !(f.closes && londonToday() > f.closes);

async function formGet(code: string) {
  const f = await formByCode(code);
  if (!f) return json(404, { error: "This form doesn't exist." });
  const s = f.settings || {};
  return json(200, {
    title: f.title, intro: String(s.intro || ""), submitLabel: String(s.submitLabel || ""), thanks: String(s.thanks || ""),
    anonymous: !!s.anonymous, open: isOpen(f), questions: Array.isArray(f.questions) ? f.questions : [],
  });
}

const clientIp = (req: Request) =>
  req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";

async function formPost(req: Request, code: string) {
  const LIMITS: Record<string, number> = { text: 500, long: 5000, email: 254 };
  if (Number(req.headers.get("content-length") || 0) > 64 * 1024) return json(413, { error: "That's too long to send." });
  const raw = await req.text();
  if (raw.length > 64 * 1024) return json(413, { error: "That's too long to send." });

  // 5 a minute per address.
  const ip = clientIp(req);
  const since = new Date(Date.now() - 60_000).toISOString();
  const { count } = await db.from("form_rate").select("ip", { count: "exact", head: true }).eq("ip", ip).gte("at", since);
  if ((count || 0) >= 5) return json(429, { error: "Too many sends - please wait a minute and try again." });
  await db.from("form_rate").insert({ ip });
  if (Math.random() < 0.05) await db.from("form_rate").delete().lt("at", new Date(Date.now() - 3600_000).toISOString());

  const f = await formByCode(code);
  if (!f) return json(404, { error: "This form doesn't exist." });
  if (!isOpen(f)) return json(400, { error: "This form is closed." });

  let body: any = {};
  try { body = JSON.parse(raw || "{}"); } catch { return json(400, { error: "That didn't arrive properly - please try again." }); }
  // Spam: the hidden field filled in, or sent under 2 seconds after loading -
  // answered "ok" so a bot learns nothing, and not saved.
  if (body.website || !(Number(body.t) >= 2000)) return json(200, { ok: true });

  const questions: any[] = Array.isArray(f.questions) ? f.questions : [];
  const given = body.answers && typeof body.answers === "object" ? body.answers : {};
  const answers: Record<string, unknown> = {}, labels: Record<string, string> = {};
  const missing: string[] = [], invalid: string[] = [];
  const isBlank = (v: unknown) => v === undefined || v === null || v === "" || v === false;
  for (const q of questions) {
    if (!q || !q.id || q.type === "info") continue;
    if (q.showIf && q.showIf.q && String(answers[q.showIf.q] ?? "") !== String(q.showIf.value)) continue;
    let v: any = given[q.id];
    if (q.type === "yesno") v = v === true || v === "true";
    else if (v === undefined || v === null) v = "";
    else v = String(v).trim();
    if (isBlank(v)) { if (q.required) missing.push(q.label); continue; }
    let ok = true;
    if (q.type === "text" || q.type === "long") ok = v.length <= LIMITS[q.type];
    else if (q.type === "email") ok = v.length <= LIMITS.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
    else if (q.type === "number") ok = v.length <= 30 && isFinite(Number(v));
    else if (q.type === "date") ok = /^\d{4}-\d{2}-\d{2}$/.test(v);
    else if (q.type === "choice") ok = (q.options || []).includes(v);
    else if (q.type !== "yesno") ok = false;
    if (!ok) { invalid.push(q.label); continue; }
    answers[q.id] = v;
    labels[q.id] = String(q.label || "");
  }
  if (missing.length) return json(400, { error: "Please answer every required question.", missing });
  if (invalid.length) return json(400, { error: "Some answers aren't valid.", invalid });
  const { error } = await db.from("form_responses").insert({ form: f.id, answers, labels });
  if (error) { console.error("Saving a form response failed", error.message); return json(500, { error: "Couldn't save that - please try again." }); }
  return json(200, { ok: true });
}

/* ------------------------------------------------------------ public: course list */

const COURSES_TTL = 300_000;

// The Book link, always with the site's staff access code added (?discount=)
// so staff land on Eventbrite with any free GSTT ticket already showing - on
// a course without one it does nothing (the user's call, 2026-12-02: no
// checks). The code reaches anyone holding a valid link.
function staffLink(ev: any, code: string) {
  const url = String(ev.url || "");
  return (url && code && withDiscount(url, code)) || url;
}
// Every hidden free ticket counts as a staff ticket (the user's call,
// 2026-12-02): reading each course's access codes would cost one Eventbrite
// call per course. So a free direct-link-only ticket shows here too, though
// the staff code doesn't show it on Eventbrite.
const isStaffTicket = (t: any) => t.hidden && t.free;

// The course's ticket types, as the booker will see them: the public ones,
// plus hidden free staff ones when the Book link carries the code to show
// them. Name, price (0 = free), places left and whether it can be booked.
const TICKET_STATUS: Record<string, string> = { AVAILABLE: "open", SOLD_OUT: "full", NOT_YET_ON_SALE: "soon", SALES_ENDED: "ended" };
function ticketTypes(ev: any, code: string) {
  return (ev.ticket_classes || [])
    .filter((t: any) => !t.hidden || (code && isStaffTicket(t)))
    .map((t: any) => {
      const total = Number(t.quantity_total), sold = Number(t.quantity_sold);
      return {
        name: String(t.name || ""), price: t.free || t.donation ? 0 : Number(t.cost?.major_value || 0),
        left: Number.isFinite(total) && Number.isFinite(sold) ? Math.max(0, total - sold) : null,
        status: TICKET_STATUS[t.on_sale_status] || "closed",
      };
    });
}

// A secret link from pub_courses_links (sent as X-Link): the staff course
// list, its signage and the Sherman today screen all need one.
async function validLink(req: Request) {
  const token = String(req.headers.get("X-Link") || "");
  if (!/^[A-Za-z0-9]{32,64}$/.test(token)) return false;
  const { data } = await db.from("pub_courses_links").select("expires").eq("token", token).eq("active", true).maybeSingle();
  return !!data && (!data.expires || new Date(data.expires).getTime() > Date.now());
}

// SaIL's live upcoming events, with venue and ticket types, from Eventbrite.
async function liveEvents(site: any) {
  const org = await orgOf(site.token, site.org);
  const events: any[] = [];
  for (let page = 1; page <= 20; page++) {
    const d = await ebGet(site.token, `/organizations/${org}/events/`, { status: "live", time_filter: "current_future",
      order_by: "start_asc", expand: "venue,ticket_availability,ticket_classes", page_size: "50", page: String(page) });
    events.push(...(d.events || []));
    if (!d.pagination?.has_more_items) break;
  }
  return events;
}

// One course card's fields - the same for both lists. `code` is the staff
// code to show hidden free tickets with (the staff list), or "" (the public
// list: public tickets only, and the plain Eventbrite link).
function courseCard(x: any, code: string) {
  const ta = x.ticket_availability || {}, lo = ta.minimum_ticket_price || {}, hi = ta.maximum_ticket_price || {};
  const tickets = ticketTypes(x, code);
  // Full and the price come from the tickets this list shows (which can
  // include hidden staff ones), so the card never says Full while its list
  // shows places; Eventbrite's own summary only when it sent no tickets.
  const prices = tickets.map((t: any) => t.price);
  return {
    name: x.name?.text || "", summary: x.summary || "", start: x.start?.local || "", end: x.end?.local || "",
    online: !!x.online_event, venue: x.venue?.name || "", url: code ? staffLink(x, code) : String(x.url || ""), image: x.logo?.url || "",
    sold_out: tickets.length ? tickets.every((t: any) => t.status === "full") : !!ta.is_sold_out,
    price_min: tickets.length ? Math.min(...prices) : Number(lo.major_value || 0),
    price_max: tickets.length ? Math.max(...prices) : Number(hi.major_value || 0),
    tickets,
  };
}

// The course list, kept COURSES_TTL under `key`; `build` makes it from the events.
async function courseList(key: string, build: (events: any[], site: any) => any[]) {
  const { data: cached } = await db.from("cache").select("value,expires").eq("key", key).maybeSingle();
  if (cached && new Date(cached.expires).getTime() > Date.now()) return json(200, cached.value);

  const { data: s } = await db.from("sites").select("id").eq("code", "sail").maybeSingle();
  const site = s ? await siteWithSecrets(s.id) : null;
  if (!site?.token) return json(503, { error: "The course list isn't set up yet." });
  try {
    const data = { updated: new Date().toISOString(), courses: build(await liveEvents(site), site) };
    await db.from("cache").upsert({ key, value: data, expires: new Date(Date.now() + COURSES_TTL).toISOString() });
    return json(200, data);
  } catch (err) {
    console.error("Course list failed", key, String(err));
    return json(502, { error: "The course list could not be loaded just now." });
  }
}

async function publicCourses(req: Request) {
  if (!(await validLink(req))) return json(404, { error: "This link isn't valid. Ask for a new one." });
  return courseList("pub_courses_upcoming", (events, site) => events.map((x) => courseCard(x, site.staffCode)));
}

// The public course list (public/upcoming/, the user's ask, 2026-12-13): no
// link needed, so it's for anyone. Never the staff code - the plain
// Eventbrite link, and only the tickets anyone can see. An event with no
// public ticket (internal, staff-only tickets) is left out, and so is an
// invite-only one; an unlisted ("private") event with public tickets stays -
// the user's call, 2026-12-13: all of SaIL's public courses are unlisted.
async function openCourses() {
  return courseList("pub_courses_open", (events) => events
    .filter((x) => !x.invite_only && (x.ticket_classes || []).some((t: any) => !t.hidden))
    .map((x) => courseCard(x, "")));
}

/* ------------------------------------------------------------ routing */

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const url = new URL(req.url);
  // The path after the function's name: /functions/v1/api/x -> /x
  const path = url.pathname.replace(/^.*?\/api(?=\/|$)/, "") || "/";
  const m = req.method;
  let r: RegExpMatchArray | null;
  try {
    if (m === "GET" && path === "/availability") return await availability(url);
    if (m === "GET" && path === "/availability/monday") return await availabilityMonday(url);
    if (m === "GET" && path === "/sherman/today") return await shermanToday(req);
    if ((r = path.match(/^\/forms\/public\/([^/]+)$/))) {
      const code = decodeURIComponent(r[1]);
      if (m === "GET") return await formGet(code);
      if (m === "POST") return await formPost(req, code);
    }
    if (m === "GET" && path === "/public/courses/upcoming") return await publicCourses(req);
    if (m === "GET" && path === "/public/courses/open") return await openCourses();
    if (m === "GET" && path === "/eventbrite/events") return await ebEvents(req, url);
    if (m === "GET" && path === "/eventbrite/certificates") return await ebCertificates(req, url);
    if (m === "GET" && (r = path.match(/^\/eventbrite\/events\/([^/]+)\/attendees$/))) return await ebAttendees(req, url, r[1]);
    if (m === "GET" && (r = path.match(/^\/eventbrite\/events\/([^/]+)\/links$/))) return await ebLinks(req, url, r[1]);
    if (m === "GET" && path === "/eventbrite/create-info") return await ebCreateInfo(req, url);
    if (m === "POST" && path === "/eventbrite/upload-slot") return await ebUploadSlot(req, url);
    if (m === "POST" && path === "/eventbrite/create") return await ebCreate(req, url);
    if (m === "POST" && path === "/eventbrite/delete") return await ebDelete(req, url);
    if (path === "/admin/users") {
      if (m === "GET") return await adminUsers(req);
      if (m === "POST") return await adminCreate(req);
    }
    if ((r = path.match(/^\/admin\/users\/([0-9a-f-]{36})$/))) {
      if (m === "PATCH") return await adminUpdate(req, r[1]);
      if (m === "DELETE") return await adminDelete(req, r[1]);
    }
    return json(404, { error: "Not found." });
  } catch (err) {
    if (err instanceof HttpError) return json(err.status, { error: err.message });
    console.error("Unexpected error", path, String(err));
    return json(500, { error: "Something went wrong on the server." });
  }
});
