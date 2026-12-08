/* Keeping an open board up to date (the user's call, 2026-12-04: "can all
   data not be live?"). Three parts:

   - Live data. Once signed in, the board listens to its tables over
     Supabase Realtime (supabase/migrations/..._realtime.sql). A change -
     anyone's, this tab's own saves included - reloads what uses that table:
     the shared booking data (core/data.js loadAll), then any view that
     lists the table in its `live` and has liveChanged(shown).
   - Waking up. Changes sent while a laptop slept are lost, so coming back
     to the tab after a while, getting back online or the connection
     re-joining reloads everything once. A new day reloads the page, so
     "today" and the financial year move on.
   - New versions. Each deploy writes version.json (.github/workflows/
     pages.yml); when it differs from the one this page loaded with, a bar
     offers a reload. Locally there's no version.json, so nothing shows.

   Nothing is redrawn while someone is in the middle of something - typing
   in a field, a pop-up or dialog open, the mouse held down - so a change
   never pulls a form from under them; it waits until they're done. */
import { sb } from "./pb.js";
import { ask } from "./dialog.js";

// The shared booking data's tables (core/data.js loadAll).
const CORE = new Set(["groups", "courses", "sessions", "session_notes", "course_notes", "rooms", "departments"]);
const TABLES = [...CORE, "invoices", "invoice_types", "price_list", "forms", "form_sets", "form_groups",
  "form_responses", "leave", "apps", "profiles", "sites"];
const SETTLE = 800;             // ms: one redraw for a burst of changes
const AWAY = 60_000;            // ms hidden before coming back counts as waking up
const VERSION_EVERY = 30 * 60_000;

let hooks = null, channel = null, joined = false, everJoined = false;
const pending = new Set();      // tables changed and not yet reloaded
let timer = null, hiddenAt = null, held = false;
const day = () => new Date().toDateString();
let loadedDay = day(), version = null, newVersion = false;

/* ------------------------------------------------------------ is now a good time? */

let pointerDown = false;
addEventListener("pointerdown", () => { pointerDown = true; }, true);
addEventListener("pointerup", () => { pointerDown = false; if(pending.size || held) later(); }, true);
addEventListener("pointercancel", () => { pointerDown = false; }, true);

// Someone is in the middle of something: a field (bar the top bar's filter,
// which a redraw leaves alone), a pop-up, dialog or the invoicer, or a drag.
function busy(){
  const a = document.activeElement;
  const typing = a && a.id !== "q" && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
  return pointerDown || typing || !!document.querySelector(".backdrop.open")
    || document.body.classList.contains("iv-open") || document.getElementById("rates-editor")?.hidden === false;
}

/* ------------------------------------------------------------ reloading */

function later(ms = SETTLE){
  clearTimeout(timer);
  timer = setTimeout(apply, ms);
}

async function apply(){
  timer = null;
  if(!hooks || document.hidden) return;              // picked up on coming back
  if(busy()){ held = true; timer = setTimeout(apply, 2000); return; }
  held = false;
  // A new day: start afresh, so today, this week and the year are right.
  if(day() !== loadedDay){ location.reload(); return; }
  if(!pending.size) return;
  const tables = new Set(pending); pending.clear();
  try{ await hooks.reload(tables, [...tables].some(t => CORE.has(t))); }
  catch(err){ console.error("Live reload failed", err); }
}

function changed(table){ pending.add(table); later(); }
const everything = () => { TABLES.forEach(t => pending.add(t)); later(0); };

/* ------------------------------------------------------------ Realtime */

function subscribe(){
  if(channel) return;
  joined = false;
  channel = sb.channel("board");
  for(const table of TABLES)
    channel.on("postgres_changes", { event: "*", schema: "public", table }, () => changed(table));
  channel.subscribe(status => {
    if(status === "SUBSCRIBED"){
      // Joined again after dropping out: whatever changed meanwhile was missed.
      if(everJoined && !joined) everything();
      joined = everJoined = true;
    }else if(status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED"){
      joined = false;
    }
  });
}

function unsubscribe(){
  if(channel) sb.removeChannel(channel).catch(() => {});
  channel = null; joined = false; everJoined = false;
}

/* ------------------------------------------------------------ new versions */

async function readVersion(){
  try{
    const r = await fetch("version.json", { cache: "no-store" });
    if(!r.ok) return null;
    return String((await r.json()).v || "") || null;
  }catch{ return null; }
}

async function checkVersion(){
  if(newVersion) return;
  const v = await readVersion();
  if(!v) return;
  if(!version){ version = v; return; }
  if(v !== version){ newVersion = true; showUpdateBar(); }
}

function showUpdateBar(){
  if(document.getElementById("update-bar")) return;
  const bar = document.createElement("div");
  bar.id = "update-bar"; bar.className = "updatebar"; bar.setAttribute("role", "status");
  bar.innerHTML = `<span>SaIL Away has been updated.</span>
    <button type="button" class="sbtn primary sm">Reload</button>`;
  bar.querySelector("button").addEventListener("click", async () => {
    // Anything half-typed is lost on a reload - check first.
    if(busy() && !(await ask("Reload now? Anything you haven't saved will be lost.", { ok: "Reload" }))) return;
    location.reload();
  });
  document.body.append(bar);
}

/* ------------------------------------------------------------ waking up */

document.addEventListener("visibilitychange", () => {
  if(document.hidden){ hiddenAt = Date.now(); return; }
  const away = hiddenAt && Date.now() - hiddenAt >= AWAY;
  hiddenAt = null;
  checkVersion();
  if(!hooks) return;
  if(away || day() !== loadedDay) everything();
  else later();                                       // changes that came in while hidden
});
addEventListener("online", () => { checkVersion(); if(hooks) everything(); });
setInterval(() => {
  checkVersion();
  if(hooks && day() !== loadedDay) later(0);
}, VERSION_EVERY);
checkVersion();

/* ------------------------------------------------------------ the shell's side */

// Signed in and the board loaded. reload(tables, core) does the work:
// the shared data again if core, then the views that use those tables.
export function startLive(h){
  hooks = h;
  loadedDay = day();
  subscribe();
}

// Signed out: stop listening, forget what was waiting.
export function stopLive(){
  hooks = null;
  unsubscribe();
  pending.clear(); held = false;
  clearTimeout(timer); timer = null;
}
