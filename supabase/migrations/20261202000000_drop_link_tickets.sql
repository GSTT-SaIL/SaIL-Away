-- Direct links are read live from each event's access codes on Eventbrite
-- (the api function's /eventbrite/events/<id>/links), so a change made in
-- Eventbrite shows at once (the user's call, 2026-12-02). The board's own
-- record of them is no longer read or written.
drop table if exists public.eb_link_tickets;
