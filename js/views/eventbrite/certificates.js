/* "Certificates" on the Tickets page (the user's ask, 2026-11-30): an item
   pop-up listing everyone booked onto one of this site's Eventbrite courses
   in the last six months - name, course, date - each with a Generate button.
   One person at a time, on purpose: picking several made mistakes too easy
   (the user's call, 2026-11-30). Admins and the site's editors (the button's
   only shown to them; the server and database check).

   - The list: /api/eventbrite/certificates (the Eventbrite token stays on
     the server). Courses that have started, cancelled and refunded bookings
     left out; each person's email comes too, never shown - it only addresses
     their certificate email. Kept 15 minutes; Refresh skips that.
   - Generate: the PDF (js/certificate/certpdf.js) put into an unsent Outlook email to the
     attendee (certemail.js, a .eml download - open it, press Send); someone
     with no email on Eventbrite gets the PDF alone. Then cert_generate() (a
     database function) counts it, and the button says "Generated",
     "2× generated" and so on - cert_generated holds the counts. */
import { pb, sb } from "../../core/pb.js";
import { esc } from "../../core/util.js";
import { site, siteId, siteColour } from "../../core/site.js";
import { openItem } from "../sheet.js";
import { certificateEmail, validEmail, nameCase } from "./certemail.js";
import { fileName, download } from "../../certificate/save.js";

const longDate = iso => iso ? new Date(iso + "T12:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";
const genLabel = n => n === 0 ? "Generate" : n === 1 ? "Generated" : `${n}× generated`;

export function openCertificates(){
  const s = site.current;
  openItem({
    pill: s ? { text: s.name, bg: `color-mix(in srgb, ${siteColour(s)} 13%, #fff)`, fg: siteColour(s) } : null,
    title: "Certificates",
    tabs: ["certs"], start: "certs",
    fill: { certs: (body, isCurrent) => build(body, isCurrent) },
  });
}

// jsPDF and the certificate layout, loaded the first time they're needed.
let maker = null;
function certificates(){
  maker ??= new Promise((ok, fail) => {
    const tag = document.createElement("script");
    tag.src = new URL("../../vendor/jspdf.umd.min.js", import.meta.url).href;
    tag.onload = () => import("../../certificate/certpdf.js").then(m => ok(m.certificatePDF), fail);
    tag.onerror = () => fail(new Error("Couldn't load the PDF maker."));
    document.head.append(tag);
  }).catch(err => { maker = null; throw err; });
  return maker;
}

function build(body, isCurrent){
  const sid = siteId();
  const S = {
    courses: new Map(),   // event id -> { id, name, date }
    people: [],           // { id, event_id, name, ticket, email }
    times: new Map(),     // attendee id -> certificates generated so far
    busy: new Set(),      // attendee ids being generated now
    gen: 0,
  };
  body.innerHTML = `<div class="certs">
    <div class="ctools">
      <input class="ed cq" type="search" placeholder="Search names or courses" aria-label="Search names or courses">
      <select class="ed ccourse" aria-label="Course"><option value="">All courses</option></select>
      <label class="cchk"><input type="checkbox" class="conly"> Not generated yet</label>
      <button type="button" class="sbtn crefresh">Refresh from Eventbrite</button>
    </div>
    <p class="ccount" role="status"></p>
    <div class="cout"><p class="loading">Loading attendees from Eventbrite&hellip;</p></div>
  </div>`;
  const $ = sel => body.querySelector(sel);

  async function load(refresh){
    const gen = ++S.gen;
    $(".crefresh").disabled = true;
    if(!S.people.length || refresh) $(".cout").innerHTML = `<p class="loading">Loading attendees from Eventbrite${refresh ? " (this can take a minute)" : ""}&hellip;</p>`;
    try{
      const [data, counts] = await Promise.all([
        pb.send("/api/eventbrite/certificates", { query: { site: sid, refresh: refresh ? "1" : undefined }, requestKey: null }),
        pb.collection("cert_generated").getFullList({ filter: pb.filter("site = {:s}", { s: sid }), fields: "attendee_id,times", requestKey: null }),
      ]);
      if(gen !== S.gen || !isCurrent()) return;
      S.courses = new Map(data.courses.map(c => [c.id, c]));
      S.people = data.attendees.map(p => ({ ...p, name: nameCase(p.name) }));   // list, certificate, email and file all use the capitalised name
      S.times = new Map(counts.map(c => [c.attendee_id, c.times]));
      S.since = data.since;
      const cur = $(".ccourse").value;
      const list = [...S.courses.values()].sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
      $(".ccourse").innerHTML = `<option value="">All courses (${list.length})</option>` +
        list.map(c => `<option value="${esc(c.id)}">${esc(longDate(c.date))} · ${esc(c.name)}</option>`).join("");
      if(S.courses.has(cur)) $(".ccourse").value = cur;
      render();
    }catch(err){
      if(gen === S.gen && isCurrent()) $(".cout").innerHTML = `<p class="cerr">Couldn't load attendees: ${esc(err?.data?.error || err.message || err)}</p>`;
    }finally{
      if(gen === S.gen && isCurrent()) $(".crefresh").disabled = false;
    }
  }

  // Newest course first; within a course, by name.
  function shown(){
    const q = $(".cq").value.trim().toLowerCase(), course = $(".ccourse").value, only = $(".conly").checked;
    return S.people.filter(p => {
      if(course && p.event_id !== course) return false;
      if(only && S.times.get(p.id)) return false;
      return !q || p.name.toLowerCase().includes(q) || (S.courses.get(p.event_id)?.name || "").toLowerCase().includes(q);
    }).sort((a, b) => {
      const A = S.courses.get(a.event_id), B = S.courses.get(b.event_id);
      return (B?.date || "").localeCompare(A?.date || "") || (A?.name || "").localeCompare(B?.name || "") || a.name.localeCompare(b.name);
    });
  }
  function render(note){
    const rows = shown();
    const done = rows.filter(p => S.times.get(p.id)).length;
    $(".ccount").textContent = note || `${rows.length} ${rows.length === 1 ? "person" : "people"} on courses since ${longDate(S.since)}, ${done} with a certificate generated.`;
    if(!S.people.length) $(".cout").innerHTML = `<p class="cnone">Nobody was booked onto a course in the last six months.</p>`;
    else if(!rows.length) $(".cout").innerHTML = `<p class="cnone">Nobody matches.</p>`;
    else $(".cout").innerHTML = `<div class="clist" role="table" aria-label="Attendees">
      <div class="crow head" role="row">
        <span role="columnheader">Name</span><span role="columnheader">Course</span><span role="columnheader">Date</span><span role="columnheader">Certificate</span>
      </div>
      ${rows.map(p => {
        const c = S.courses.get(p.event_id) || {}, n = S.times.get(p.id) || 0, busy = S.busy.has(p.id);
        return `<div class="crow" role="row" data-id="${esc(p.id)}">
          <span class="cname" role="cell">${esc(p.name)}${p.ticket ? `<span class="cticket">${esc(p.ticket)}</span>` : ""}</span>
          <span class="ccourse-name" role="cell">${esc(c.name || "")}</span>
          <span class="cdate" role="cell">${esc(longDate(c.date))}</span>
          <span class="ccert" role="cell"><button type="button" class="sbtn sm cg${n ? " done" : ""}" ${busy ? "disabled" : ""}
            aria-label="${esc(genLabel(n))} - certificate for ${esc(p.name)}">${busy ? "Generating&hellip;" : esc(genLabel(n))}</button></span>
        </div>`;
      }).join("")}
    </div>`;
  }

  // One person's certificate as a download - an Outlook draft to them with
  // the PDF attached, or the PDF alone with no email - then counted.
  async function generate(p){
    if(S.busy.has(p.id)) return;
    S.busy.add(p.id); render();
    let emailed;
    try{
      const certificatePDF = await certificates();
      const c = S.courses.get(p.event_id) || {};
      const person = { name: p.name, email: p.email, course: c.name || "", date: c.date };
      const bytes = new Uint8Array((await certificatePDF([person])).output("arraybuffer"));
      const base = fileName(`Certificate - ${p.name}`);
      emailed = validEmail(p.email);
      if(emailed) download(certificateEmail(person, bytes), base + ".eml");
      else download(new Blob([bytes], { type: "application/pdf" }), base + ".pdf");
    }catch(err){
      S.busy.delete(p.id);
      if(isCurrent()) render(`Couldn't make the certificate: ${err.message || err}`);
      return;
    }
    const { data, error } = await sb.rpc("cert_generate", { p_site: sid, p_people: [{ event_id: p.event_id, attendee_id: p.id }] });
    S.busy.delete(p.id);
    if(!error) for(const r of data) S.times.set(r.attendee_id, r.times);
    if(!isCurrent()) return;
    render(error ? `Made, but couldn't record it: ${error.message}`
      : emailed ? `Email to ${p.name} ready to send - open it in Outlook and press Send.`
      : `${p.name} has no email address on Eventbrite, so the PDF was downloaded instead.`);
  }

  // ---- wiring ----
  $(".crefresh").addEventListener("click", () => load(true));
  for(const sel of [".cq", ".ccourse", ".conly"]) $(sel).addEventListener("input", () => render());
  $(".cout").addEventListener("click", e => {
    const btn = e.target.closest(".cg"); if(!btn) return;
    const person = S.people.find(p => p.id === btn.closest(".crow[data-id]").dataset.id);
    if(person) generate(person);
  });
  load(false);
}
