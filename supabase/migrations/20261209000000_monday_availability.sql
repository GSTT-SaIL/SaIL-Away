-- Room availability from Monday (temporary, the user's call, 2026-12-09):
-- while SaIL pilots without the board's own rooms, the public availability
-- page can draw its grid from the Monday facilities board instead
-- (availability.html?site=sail&source=monday, the api's
-- /availability/monday). The site's Monday API token and board id live with
-- its other secrets; a superuser fills them in in Supabase Studio. Drop both
-- columns when the pilot ends.
alter table public.site_secrets
  add column monday_token text not null default '',
  add column monday_board text not null default '';
