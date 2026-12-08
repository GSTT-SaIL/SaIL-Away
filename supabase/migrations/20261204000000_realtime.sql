-- Live data (the user's call, 2026-12-04): the board's tables send their
-- changes over Supabase Realtime, so an open board updates itself
-- (js/core/live.js). Row-level security still decides who hears about an
-- insert or update; a delete sends only the row's id.
--
-- Left out on purpose: secrets and server-only tables (site_secrets, cache,
-- eb_created, eb_images, pub_courses_links, ref_counters, form_rate), each
-- person's own settings (user_prefs) and certificate counts (cert_generated,
-- read fresh whenever the Certificates pop-up opens).
alter publication supabase_realtime add table
  public.groups, public.courses, public.sessions, public.session_notes, public.course_notes,
  public.rooms, public.departments,
  public.invoices, public.invoice_types, public.price_list,
  public.forms, public.form_sets, public.form_groups, public.form_responses,
  public.leave, public.apps, public.profiles, public.sites;
