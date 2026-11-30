-- Certificates app (apps/certificates/): who attended each past Eventbrite
-- course, marked by hand, ready for certificates. Kept apart from the
-- Tickets view until certificates are part of the board proper.
--
-- One row per Eventbrite attendee, made the first time someone ticks it.
-- Everyone on the site sees the marks; admins and the site's editors change
-- them. No deletes - untick instead. Who marked it, and when, is set here,
-- not by the browser.
create table public.cert_attendance (
  id text primary key default app.new_id(),
  site text not null references public.sites(id) on delete cascade,
  event_id text not null check (event_id ~ '^[0-9]{1,30}$'),
  attendee_id text not null unique check (attendee_id ~ '^[0-9]{1,30}$'),
  attended boolean not null default false,
  marked_by uuid references public.profiles(id) on delete set null,
  updated timestamptz not null default now()
);
create index cert_attendance_site on public.cert_attendance (site);

create function app.cert_attendance_stamp() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    -- An attendee stays on the course and site they were first marked under.
    new.site := old.site; new.event_id := old.event_id; new.attendee_id := old.attendee_id;
  end if;
  new.marked_by := auth.uid();
  new.updated := now();
  return new;
end $$;
create trigger cert_attendance_stamp before insert or update on public.cert_attendance
  for each row execute function app.cert_attendance_stamp();

alter table public.cert_attendance enable row level security;
grant select, insert, update on public.cert_attendance to authenticated;
create policy read on public.cert_attendance for select to authenticated using (app.can_read(site));
create policy add on public.cert_attendance for insert to authenticated with check (app.can_write(site));
create policy change on public.cert_attendance for update to authenticated
  using (app.can_write(site)) with check (app.can_write(site));
