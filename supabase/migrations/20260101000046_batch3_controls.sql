-- Audit batch 3: operational controls. All additive; nothing is dropped. Run migrations 1 to 45 first.
--
-- 1. Email outbox: a job is claimed with a time-limited lease before it is sent, so overlapping runs cannot send the same email twice.
-- 2. AI budget: the projected cost of a paid call is reserved (under a lock) before the call, so parallel calls cannot overspend the monthly cap.
-- 3. AI settings: a switch that stops statement text and other documents being sent to an AI provider.
-- 4. Currency: the organisation's reporting currency cannot be changed once it has statements, settlements or advances.

-- ---------- 1. email outbox claim ----------
alter table public.notification_outbox
  add column if not exists claimed_at timestamptz,
  add column if not exists claim_token uuid;

create or replace function public.claim_notification_outbox(p_limit int, p_max_attempts int, p_lease_seconds int)
returns table (id uuid, user_id uuid, notification_id uuid, attempts int, claim_token uuid)
language sql security definer set search_path = public as $$
  with picked as (
    select o.id from public.notification_outbox o
    where o.status = 'pending' and o.attempts < p_max_attempts
      and (o.claimed_at is null or o.claimed_at < now() - make_interval(secs => p_lease_seconds))
    order by o.created_at
    limit greatest(p_limit, 1)
    for update skip locked
  )
  update public.notification_outbox o
     set claimed_at = now(), claim_token = gen_random_uuid()
    from picked
   where o.id = picked.id
  returning o.id, o.user_id, o.notification_id, o.attempts, o.claim_token
$$;
revoke all on function public.claim_notification_outbox(int, int, int) from public, anon, authenticated;

-- ---------- 2. AI budget reservation ----------
alter table public.ai_usage drop constraint if exists ai_usage_status_check;
alter table public.ai_usage add constraint ai_usage_status_check
  check (status in ('ok','rate_limited','quota','error','skipped_budget','reserved'));

-- Used so far this month. A reservation counts toward the paid cost for 10 minutes (a call that crashed releases its reservation by itself).
create or replace function public.ai_usage_this_month(p_org uuid)
returns table (tier text, tokens bigint, cost_usd numeric)
language sql stable security definer set search_path = public as $$
  select u.tier,
         coalesce(sum(case when u.status = 'ok' then u.prompt_tokens + u.completion_tokens else 0 end), 0)::bigint,
         coalesce(sum(case when u.status = 'ok' or (u.status = 'reserved' and u.created_at > now() - interval '10 minutes') then u.cost_usd else 0 end), 0)
  from public.ai_usage u
  where u.org_id = p_org and u.status in ('ok', 'reserved') and u.created_at >= date_trunc('month', now())
    and (public.has_permission(p_org, 'ai.view') or (select auth.uid()) is null)
  group by u.tier
$$;

-- Reserves the projected cost of one paid call. Returns the reservation id, or null when the call would take the month over the cap.
create or replace function public.ai_reserve_paid(
  p_org uuid, p_user uuid, p_config uuid, p_provider text, p_model text, p_purpose text, p_cap numeric, p_projected numeric
) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_used numeric; v_id bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('ai_budget:' || p_org::text, 0));
  select coalesce(sum(cost_usd), 0) into v_used from public.ai_usage
   where org_id = p_org and tier = 'paid' and created_at >= date_trunc('month', now())
     and (status = 'ok' or (status = 'reserved' and created_at > now() - interval '10 minutes'));
  if v_used + coalesce(p_projected, 0) > p_cap then return null; end if;
  insert into public.ai_usage (org_id, user_id, model_config_id, provider, model, tier, purpose, status, cost_usd)
  values (p_org, p_user, p_config, p_provider, p_model, 'paid', p_purpose, 'reserved', coalesce(p_projected, 0))
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.ai_reserve_paid(uuid, uuid, uuid, text, text, text, numeric, numeric) from public, anon, authenticated;

-- ---------- 3. document transfer switch ----------
alter table public.ai_settings add column if not exists allow_document_transfer boolean not null default true;

-- ---------- 4. one reporting currency per organisation ----------
create or replace function public.guard_reporting_currency() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.reporting_currency is distinct from old.reporting_currency and (
       exists (select 1 from public.statement_lines where org_id = old.id)
    or exists (select 1 from public.settlements where org_id = old.id)
    or exists (select 1 from public.advances where org_id = old.id)
  ) then
    raise exception 'The reporting currency cannot be changed once the organisation has statements, settlements or advances, because past amounts are kept in the old currency. Contact support to plan a conversion.' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists organizations_guard_currency on public.organizations;
create trigger organizations_guard_currency before update on public.organizations
for each row execute function public.guard_reporting_currency();
