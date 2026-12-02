-- Team page: last login time and "online now". Additive: one new table and two functions, nothing existing is changed.
-- last_seen_at is refreshed by a light heartbeat while a person has the app open (at most once a minute is stored).
-- last_login_at comes from the sign-in time Supabase Auth already keeps. Only people who can manage users can read other people's presence.
-- Run migrations 1 to 40 first.

create table public.user_presence (
  user_id uuid primary key references auth.users(id) on delete cascade,
  last_seen_at timestamptz not null default now(),
  last_login_at timestamptz
);
alter table public.user_presence enable row level security;
revoke all on public.user_presence from anon, authenticated;     -- no policies: reached only through the two functions below

-- Called by the signed-in person's own browser. Writes only their own row, and at most once a minute.
create or replace function public.touch_presence() returns void
language plpgsql security definer set search_path = public, auth as $$
declare
  v_uid uuid := (select auth.uid());
  v_login timestamptz;
begin
  if v_uid is null then return; end if;
  select u.last_sign_in_at into v_login from auth.users u where u.id = v_uid;
  insert into public.user_presence (user_id, last_seen_at, last_login_at) values (v_uid, now(), coalesce(v_login, now()))
  on conflict (user_id) do update
    set last_seen_at = now(), last_login_at = coalesce(v_login, public.user_presence.last_login_at)
    where public.user_presence.last_seen_at < now() - interval '60 seconds'
       or public.user_presence.last_login_at is distinct from coalesce(v_login, public.user_presence.last_login_at);
end $$;

-- Presence of the members of one organisation. Empty unless the caller has users.manage in that organisation.
-- A member who has not opened the app since this was added still shows their last sign-in from Supabase Auth.
create or replace function public.team_presence(p_org uuid)
returns table (user_id uuid, last_seen_at timestamptz, last_login_at timestamptz)
language sql stable security definer set search_path = public, auth as $$
  select m.user_id, p.last_seen_at, coalesce(p.last_login_at, u.last_sign_in_at)
  from public.memberships m
  left join public.user_presence p on p.user_id = m.user_id
  left join auth.users u on u.id = m.user_id
  where m.org_id = p_org and public.has_permission(p_org, 'users.manage')
$$;

revoke execute on function public.touch_presence(), public.team_presence(uuid) from public, anon;
grant execute on function public.touch_presence(), public.team_presence(uuid) to authenticated;
