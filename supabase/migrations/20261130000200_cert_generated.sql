-- Certificates app: attendance marks are dropped (the user's call,
-- 2026-11-30) - each person gets a Generate button instead, and the board
-- counts how many times a certificate was made for them ("2× generated").
-- cert_attendance was never used, so it goes.
drop table public.cert_attendance;
drop function app.cert_attendance_stamp();

-- One row per Eventbrite attendee, made the first time a certificate is
-- generated. Everyone on the site sees the counts; only cert_generate()
-- changes them, for admins and the site's editors.
create table public.cert_generated (
  id text primary key default app.new_id(),
  site text not null references public.sites(id) on delete cascade,
  event_id text not null check (event_id ~ '^[0-9]{1,30}$'),
  attendee_id text not null unique check (attendee_id ~ '^[0-9]{1,30}$'),
  times integer not null default 0 check (times >= 0),
  last_by uuid references public.profiles(id) on delete set null,
  last_at timestamptz not null default now()
);
create index cert_generated_site on public.cert_generated (site);
alter table public.cert_generated enable row level security;
grant select on public.cert_generated to authenticated;
create policy read on public.cert_generated for select to authenticated using (app.can_read(site));

-- Count one more certificate for each attendee given ([{event_id, attendee_id}],
-- up to 500), in one go. Returns each one's new count. An attendee already
-- counted under another site is refused, so nobody can bump another site's.
create function public.cert_generate(p_site text, p_people jsonb)
returns table (attendee_id text, times integer) language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
begin
  if not app.can_write(p_site) then
    raise exception 'Only admins and this site''s editors can generate certificates.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_people) <> 'array' or jsonb_array_length(p_people) > 500 then
    raise exception 'Send a list of up to 500 people.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_people) x
             join public.cert_generated g on g.attendee_id = x->>'attendee_id' where g.site <> p_site) then
    raise exception 'Someone in that list belongs to another site.' using errcode = '42501';
  end if;
  return query
  insert into public.cert_generated as g (site, event_id, attendee_id, times, last_by, last_at)
  select distinct on (x->>'attendee_id') p_site, x->>'event_id', x->>'attendee_id', 1, auth.uid(), now()
    from jsonb_array_elements(p_people) x
  on conflict on constraint cert_generated_attendee_id_key
    do update set times = g.times + 1, last_by = auth.uid(), last_at = now()
  returning g.attendee_id, g.times;
end $$;
revoke all on function public.cert_generate(text, jsonb) from public, anon;
grant execute on function public.cert_generate(text, jsonb) to authenticated;
