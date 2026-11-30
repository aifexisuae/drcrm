-- 1. Sign-in and password-reset throttling, kept in the database so it holds across every server instance.
-- Only the server (service role) can use these; people never see the table.
create table public.auth_throttle (
  key text primary key,
  attempts int not null default 0,
  window_start timestamptz not null default now(),
  blocked_until timestamptz
);
alter table public.auth_throttle enable row level security;
revoke all on public.auth_throttle from anon, authenticated;

-- Seconds left on a block for this key (0 = not blocked).
create or replace function public.throttle_wait(p_key text) returns int language sql stable security definer set search_path = public as $$
  select coalesce(greatest(ceil(extract(epoch from (blocked_until - now())))::int, 0), 0) from public.auth_throttle where key = p_key
$$;

-- Counts one attempt (a failed sign-in, or a reset request). When the count in the window reaches the limit, the key is blocked.
create or replace function public.throttle_hit(p_key text, p_limit int, p_window_seconds int, p_block_seconds int) returns int
language plpgsql security definer set search_path = public as $$
declare r public.auth_throttle%rowtype;
begin
  insert into public.auth_throttle as t (key, attempts, window_start) values (p_key, 1, now())
  on conflict (key) do update set
    attempts = case when t.window_start < now() - make_interval(secs => p_window_seconds) then 1 else t.attempts + 1 end,
    window_start = case when t.window_start < now() - make_interval(secs => p_window_seconds) then now() else t.window_start end,
    blocked_until = case when t.window_start < now() - make_interval(secs => p_window_seconds) then null else t.blocked_until end
  returning * into r;
  if r.attempts >= p_limit then
    update public.auth_throttle set blocked_until = now() + make_interval(secs => p_block_seconds) where key = p_key;
    return p_block_seconds;
  end if;
  return 0;
end $$;

create or replace function public.throttle_clear(p_key text) returns void language sql security definer set search_path = public as $$
  delete from public.auth_throttle where key = p_key
$$;

create or replace function public.throttle_cleanup() returns int language sql security definer set search_path = public as $$
  with d as (delete from public.auth_throttle where window_start < now() - interval '1 day' and (blocked_until is null or blocked_until < now()) returning 1) select count(*)::int from d
$$;

revoke execute on function public.throttle_wait(text), public.throttle_hit(text, int, int, int), public.throttle_clear(text), public.throttle_cleanup() from public, anon, authenticated;
grant execute on function public.throttle_wait(text), public.throttle_hit(text, int, int, int), public.throttle_clear(text), public.throttle_cleanup() to service_role;

-- 2. Nine functions that anonymous visitors could call (each refused inside, but they should not be reachable at all).
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig, p.proname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('activate_my_memberships','adjustment_guard','am_i_platform_admin','list_support_admins','my_memberships',
                                                  'platform_add_member','platform_create_organization','platform_org_stats','platform_set_org_status')
  loop
    execute format('revoke execute on function %s from public, anon', f.sig);
    if f.proname <> 'adjustment_guard' then execute format('grant execute on function %s to authenticated, service_role', f.sig); end if;
  end loop;
end $$;
