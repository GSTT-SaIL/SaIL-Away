-- Link-only tickets (js/views/eventbrite/create.js, kind "link"): hidden
-- tickets, paid or free, that only a direct link shows. Each gets its own
-- Eventbrite access code; the link is the event URL with ?discount=<code>.
--
-- Eventbrite can't tell these apart from the hidden free staff tickets, so
-- the board records them here:
--   * the Tickets pop-up shows each one's direct link again later, and
--   * the public course list leaves them out (it shows hidden free tickets
--     as staff tickets, which the staff code reveals - it doesn't reveal these).
-- Server and Studio only, like eb_created: no grants, no policies.
create table public.eb_link_tickets (
  id text primary key default app.new_id(),
  site text not null references public.sites(id) on delete cascade,
  event_id text not null,
  ticket_class_id text not null unique,
  name text not null default '',
  code text not null,
  created timestamptz not null default now()
);
create index eb_link_tickets_event on public.eb_link_tickets (site, event_id);
alter table public.eb_link_tickets enable row level security;
revoke all on public.eb_link_tickets from anon, authenticated;
