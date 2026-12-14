<p align="center">
	<img src="Thumb.png" alt="SaIL Away logo" width="640">
</p>

# SaIL-Away

The SaIL Centre's facilities board - courses, timetable, rota, staff leave,
quotes and invoices, forms, Eventbrite listings - as a static site on
**GitHub Pages** with **Supabase** behind it. No server of our own, no Docker.

**Status: a test site.** Everything in it is sample data; nothing here is live.

```
index.html, availability.html, form.html, styleguide.html, 404.html   the pages
apps/<name>/                    standalone apps opened from an Apps card (see below)
css/, js/, assets/, public/     what the pages use (js/config.js says where Supabase is)
supabase/migrations/            the database: tables, row-level security, triggers
supabase/functions/api/         the server routes (Eventbrite, public pages) - one Edge Function
tools/seed.mjs                  sample data + test accounts for an empty database
tools/run.sh                    runs tools with the secrets they need
tests/                          end-to-end tests (Playwright)
.github/workflows/pages.yml     publishes the site on every push to main
docs/DESIGN.md                  how it looks, and every design decision
```

## How it fits together

- **The pages** are plain HTML/CSS/JS modules - no build step. They talk to
  Supabase with the project's *publishable* key, which is public by design.
- **Row-level security is the boundary.** Every table has policies; signed
  out, the API returns nothing. Roles: **admin** (every site, changes
  anything), **editor** (changes things on their sites), **viewer** (reads
  their sites). See the top of `supabase/migrations/20261123000000_schema.sql`.
- **Triggers do what the server used to:** keep sites apart, number quotes
  and invoices, clean notes HTML, check leave and staff allocations.
- **The `api` Edge Function** holds anything that needs a secret or must be
  public: Eventbrite (tokens stay server-side), the public availability page,
  public forms, and the staff course list.
- **An open board keeps itself up to date** (`js/core/live.js`). It listens
  to its tables over Supabase Realtime (switched on per table in
  `supabase/migrations/20261204000000_realtime.sql` - add a new table
  there, and in `TABLES` in live.js), and reloads what changed: the shared
  data, then any view whose `live` lists the table. It waits while someone
  is typing, has a pop-up open or is dragging. Coming back to the tab after
  a minute away, or back online, reloads everything; a new day reloads the
  page. Each deploy writes `version.json`; an open board that sees a new
  one offers a Reload. Eventbrite data isn't live - Tickets has Refresh.

## Accounts and settings

On the board's **Admin** page (admins only, `js/views/admin.js`):

- **People:** add an account with a name, email and starting password, and
  set its role, sites and Staff page. Tell them the password yourself -
  there are no invite or reset emails. An admin can't remove their own
  admin role or delete their own account. Accounts go through the `api`
  function's `/admin/users` routes, which need the server key.
- **Sites:** name, full name, colour, logo, number prefix, order and pages.
- **Rooms and departments:** add, rename, reorder, delete. A rename updates
  the sessions or courses using it; one still in use can't be deleted.

On the **Apps** page in **Edit** mode (admins, and editors on their sites):

- **Apps:** add, change and delete cards - title, description, link,
  picture, who sees it, sites and order. Pictures upload to the private
  `SaIL-Away` bucket under `apps/` (PNG, JPEG or WebP, up to 5 MB);
  signed-in people get short-lived links. An app on several sites can only
  be changed by an admin or an editor of all of them.

In **Supabase Studio** only:

- **The first admin**, or anyone when no admin can: Authentication -> Add
  user, then set `role` in the `profiles` table. (Invites send a link the
  board can't use yet - add people with a password instead.)
- **Adding or deleting a site, and its code:** the `sites` table.
- **Tidying old app pictures:** replaced ones stay in the bucket.
- **Eventbrite tokens and the staff access code:** `site_secrets` - never in
  the repo. Tokens never reach a browser; the staff code goes into every
  Book link on the staff course list (`public/courses`) and every QR code
  on its signage page, so anyone with a valid course-list link (or who
  scans a code) can see it, and into the GSTT staff link in the
  Tickets pop-up, which anyone on the site can see.
- Public sign-ups are switched off.

## Working on it

Secrets live outside the repo in `~/.config/sail-away.env` (plain
`KEY=VALUE` lines): `SUPABASE_PROJECT_REF`, `SUPABASE_ACCESS_TOKEN`,
`SUPABASE_DB_PASSWORD`, `SUPABASE_PUBLISHABLE_KEY`, and the test accounts'
`TEST_*_PASSWORD`s.

```
npm ci && npx playwright install chromium     # once
npx supabase db push --remote                 # apply new migrations
npx supabase functions deploy api --use-api --no-verify-jwt
tools/run.sh seed                             # sample data, empty database only
tools/run.sh test                             # the tests
tools/run.sh sql < query.sql                  # SQL as the database owner
```

To see the board locally, serve the repo from a folder named like the Pages
one - e.g. `python3 -m http.server` in a parent folder holding a
`SaIL-Away` link to the repo - and open `/SaIL-Away/`.

Form links are `form.html#<code>`; the public availability page is
`availability.html?site=<code>`.

### Apps

A tool of its own, opened from a card on the Apps page, lives in its own
folder: `apps/<name>/index.html` plus its own CSS, the folder and files
named after the app (the user's call, 2026-12-02 - so apps don't pile up
in the top folder). It uses the board's shared files (`css/base.css`, `js/`) from `../../`,
never a copy. Its card is a row in `apps` (Apps page, Edit) pointing at
`https://gstt-sail.github.io/SaIL-Away/apps/<name>/`, opened in a new
tab; add it to
`tools/seed.mjs` too. (`apps/` is published as a whole by
`.github/workflows/pages.yml`, so a new app needs nothing added there.)
**`public/upcoming/`** (the user's ask, 2026-12-13) is the staff course
list for anyone - no link. The api's `/public/courses/open` sends only
courses with a ticket anyone can buy, only those tickets, and the plain
Eventbrite link, never the staff code. Courses with internal (hidden)
tickets only, and invite-only ones, are left out; unlisted ("private")
Eventbrite events with public tickets stay in, as all of SaIL's are
(the user's call). Kept 5 minutes, apart from the staff list's cache.
**`public/courses/flyer.html#<token>`** (the user's ask, 2026-12-13) is
SaIL FlyerGen Multi (GSTT-SaIL/SaIL-FlyerGen-Multi) fed by the course list:
up to six of the next 15 courses with places, ticked in the left panel
(the first six to start), read like the signage page, with one
"Scan to book" code that opens the staff course list with the same link -
so a printed flyer's code keeps working after its courses have passed, and
stops when that link is switched off. Give flyers a link of their own.
Pages that belong to a board feature (`form.html`,
`availability.html`, `public/courses/`, its 16:9 `signage.html` and its printable `flyer.html`, and the public `public/upcoming/`) aren't apps - though an Apps card
can point at one: SaIL has a **Room availability** card for
`availability.html?site=sail&source=monday` while it pilots without the
Timetable (the user's calls, 2026-12-08 and 2026-12-09). `source=monday`
draws the grid from the site's Monday facilities board instead of its rooms
(the api's `/availability/monday`, with `site_secrets.monday_token` and
`monday_board`): every course's dates but the CANCELLED group's, only the
rooms in `MONDAY_ROOMS`, whole days, no times; kept 5 minutes. When the
pilot ends, delete the card, that route, the `source` option and the two
columns (a new migration). A **Sherman today** card points at
`public/sherman/#<token>` (a course-list link, so the bookings can't be
read by anyone who finds the page here), a 16:9 lobby screen of today's sessions in the Sherman
Education Centre (the api's `/sherman/today`, title, rooms and
times only): it reads the Room Bookings 2026 and 2027 boards in Monday's
Sherman workspace (`SHERMAN_BOARDS`, the Events group only) with SaIL's
Monday token, kept 2 minutes. A new year's board needs adding there.

- **`apps/sail-certificate/`** - one SaIL course certificate made by hand,
  with optional custom details (bold, bullets), as a PDF. A plain public
  page - no sign-in (the user's call: a public page gains nothing from one). The certificate itself is
  `js/certificate/certpdf.js`, shared with the Tickets Certificates pop-up.

### Kiosk screens (Raspberry Pi)

The 16:9 pages (`public/courses/signage.html`, `public/sherman/`) run on
Raspberry Pis with **FullPageOS 0.14.0** (bookworm, armhf - one image for
every Pi, Zero 2 W included; a plain Zero W is too slow for Chromium). Flash
it with Raspberry Pi Imager, then edit three files on the card's boot
partition from any computer, keeping each original as `<file>.old`:

- **`fullpageos.txt`** - the page to show, with a course-list link's code
  after the `#`. Give each screen its own row in `pub_courses_links`
  (labelled with the screen) so one can be switched off alone. Options go
  before the `#`: `?still` stops the cards floating (use it on a Zero),
  `?debug` shows the window and screen sizes the browser reports.
- **`wifi.nmconnection`** - uncomment it, set `ssid` and `psk`, and add
  `autoconnect-retries=0` under `[connection]` and `powersave=2` under
  `[wifi]`. Without those the Wi-Fi dropped after about an hour and never
  came back (2026-12-10). A Zero 2 W only sees 2.4 GHz networks.
- **`cmdline.txt`** - append `video=HDMI-A-1:1920x1080@60` (and
  `video=HDMI-A-2:...` on a Pi with two ports) to the one line. The KMS
  driver ignores `config.txt`'s HDMI settings, and a TV that offers 4K
  otherwise leaves the page small in the middle.

The pages do the rest: they keep the last list through a network drop,
reload at 3am only if the site answers, and use UK time whatever the Pi's
clock zone. The course signage also opens with no network at all, once it
has been shown online once: `public/courses/signage-sw.js` keeps a copy of
the page and its photos in the browser (FullPageOS keeps Chromium's profile
across restarts), and the page keeps its last list in localStorage. Never
put a link's code in this repo.
