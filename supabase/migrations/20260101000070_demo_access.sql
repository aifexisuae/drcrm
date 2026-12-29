-- =====================================================================
-- Client demo page (/demo): only email addresses approved by the platform admin can open it.
-- The visitor proves the address with a 6-digit code. Removing a guest ends their access at once.
-- Tables have RLS on and no grants. Admin functions need the platform admin with MFA; the rest run for the server only.
-- Codes and session tokens are stored as hashes, never as they are. Safe to run twice.
-- =====================================================================
do $$ begin
  if to_regprocedure('public.platform_require_admin()') is null then raise exception 'STOP: run migration 20260101000069_platform_billing.sql first'; end if;
end $$;

create table if not exists public.platform_demo_guests (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(btrim(email)) and length(email) between 5 and 254),
  company text not null default '' check (length(company) <= 120),
  added_at timestamptz not null default now(),
  added_by uuid,
  removed_at timestamptz,
  verified_at timestamptz,
  code_hash text,
  code_expires_at timestamptz,
  code_attempts int not null default 0,
  code_sent_at timestamptz,
  codes_day date,
  codes_today int not null default 0,
  mail_error text
);
create table if not exists public.platform_demo_sessions (
  token_hash text primary key,
  guest_id uuid not null references public.platform_demo_guests(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists platform_demo_sessions_guest on public.platform_demo_sessions (guest_id);
create table if not exists public.platform_demo_views (
  guest_id uuid not null references public.platform_demo_guests(id) on delete cascade,
  section text not null check (section ~ '^[a-z-]{1,40}$'),
  times int not null default 1,
  last_at timestamptz not null default now(),
  primary key (guest_id, section)
);
alter table public.platform_demo_guests enable row level security;
alter table public.platform_demo_sessions enable row level security;
alter table public.platform_demo_views enable row level security;
revoke all on public.platform_demo_guests, public.platform_demo_sessions, public.platform_demo_views from public, anon, authenticated;

-- ---------- platform admin ----------
create or replace function public.platform_demo_list()
returns table (id uuid, email text, company text, added_at timestamptz, removed_at timestamptz, verified_at timestamptz, code_sent_at timestamptz, mail_error text, last_at timestamptz, sections jsonb)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.platform_require_admin();
  return query
    select g.id, g.email, g.company, g.added_at, g.removed_at, g.verified_at, g.code_sent_at, g.mail_error,
      (select max(v.last_at) from public.platform_demo_views v where v.guest_id = g.id),
      (select coalesce(jsonb_object_agg(v.section, v.times), '{}'::jsonb) from public.platform_demo_views v where v.guest_id = g.id)
    from public.platform_demo_guests g order by g.removed_at is not null, g.added_at desc;
end $$;

/* Adds an address, or gives access back to one that was removed. */
create or replace function public.platform_demo_add(p_email text, p_company text default '') returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_email text := lower(btrim(p_email));
begin
  perform public.platform_require_admin();
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then raise exception 'Enter a valid email address'; end if;
  insert into public.platform_demo_guests as g (email, company, added_by) values (v_email, left(btrim(coalesce(p_company, '')), 120), (select auth.uid()))
  on conflict (email) do update set removed_at = null, company = case when excluded.company <> '' then excluded.company else g.company end
  returning g.id into v_id;
  return v_id;
end $$;

/* Ends access now: every open session is deleted and any code stops working. The viewing history stays. */
create or replace function public.platform_demo_remove(p_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare v_email text;
begin
  perform public.platform_require_admin();
  update public.platform_demo_guests set removed_at = coalesce(removed_at, now()), code_hash = null where id = p_id returning email into v_email;
  if v_email is null then raise exception 'That guest no longer exists'; end if;
  delete from public.platform_demo_sessions where guest_id = p_id;
  return v_email;
end $$;

-- ---------- server only ----------
/* Stores a new code. Returns the guest id, or null when no email may be sent: not approved, asked again within a minute, or 10 codes today. */
create or replace function public.demo_code_start(p_email text, p_code_hash text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  update public.platform_demo_guests set code_hash = p_code_hash, code_expires_at = now() + interval '10 minutes', code_attempts = 0, code_sent_at = now(), mail_error = null,
      codes_today = case when codes_day = current_date then codes_today + 1 else 1 end, codes_day = current_date
   where email = lower(btrim(p_email)) and removed_at is null
     and (code_sent_at is null or code_sent_at < now() - interval '60 seconds')
     and (codes_day is distinct from current_date or codes_today < 10)
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.demo_mail_failed(p_id uuid, p_error text) returns void
language sql security definer set search_path = public as $$
  update public.platform_demo_guests set mail_error = left(p_error, 200), code_sent_at = null where id = p_id
$$;

/* A code works once, for 10 minutes, with 5 tries. The row lock makes parallel guesses wait their turn. */
create or replace function public.demo_code_verify(p_email text, p_code_hash text, p_token_hash text) returns boolean
language plpgsql security definer set search_path = public as $$
declare g public.platform_demo_guests%rowtype;
begin
  select * into g from public.platform_demo_guests where email = lower(btrim(p_email)) and removed_at is null for update;
  if not found or g.code_hash is null or g.code_expires_at < now() or g.code_attempts >= 5 then return false; end if;
  if g.code_hash is distinct from p_code_hash then
    update public.platform_demo_guests set code_attempts = code_attempts + 1 where id = g.id;
    return false;
  end if;
  update public.platform_demo_guests set code_hash = null, verified_at = now() where id = g.id;
  insert into public.platform_demo_sessions (token_hash, guest_id) values (p_token_hash, g.id);
  return true;
end $$;

/* Is this session still allowed? With a section, also notes that its video was opened (a video is fetched in many pieces, so once per 5 minutes). */
create or replace function public.demo_session_check(p_token_hash text, p_section text default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_guest uuid;
begin
  select s.guest_id into v_guest from public.platform_demo_sessions s join public.platform_demo_guests g on g.id = s.guest_id
   where s.token_hash = p_token_hash and g.removed_at is null;
  if v_guest is null then return false; end if;
  if p_section is not null then
    insert into public.platform_demo_views as v (guest_id, section) values (v_guest, p_section)
    on conflict (guest_id, section) do update set times = v.times + 1, last_at = now() where v.last_at < now() - interval '5 minutes';
  end if;
  return true;
end $$;

revoke execute on function public.platform_demo_list(), public.platform_demo_add(text, text), public.platform_demo_remove(uuid),
  public.demo_code_start(text, text), public.demo_mail_failed(uuid, text), public.demo_code_verify(text, text, text), public.demo_session_check(text, text) from public, anon, authenticated;
grant execute on function public.platform_demo_list(), public.platform_demo_add(text, text), public.platform_demo_remove(uuid) to authenticated;
grant execute on function public.demo_code_start(text, text), public.demo_mail_failed(uuid, text), public.demo_code_verify(text, text, text), public.demo_session_check(text, text) to service_role;

notify pgrst, 'reload schema';
select 'Client demo access is ready' as result, count(*) as guests from public.platform_demo_guests;
