-- =====================================================================
-- Notifications (in-app + email outbox) and AI gateway configuration
-- =====================================================================

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null,
  title text not null,
  body text not null default '',
  link text,
  severity text not null default 'info' check (severity in ('info','success','warning','critical')),
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications (user_id, created_at desc);
create index notifications_unread_idx on public.notifications (user_id) where read_at is null;

create table public.notification_preferences (
  user_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  event_type text not null,
  in_app boolean not null default true,
  email boolean not null default false,
  primary key (user_id, org_id, event_type)
);

create table public.notification_outbox (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  notification_id uuid not null references public.notifications(id) on delete cascade,
  channel text not null default 'email' check (channel in ('email')),
  status text not null default 'pending' check (status in ('pending','sent','failed')),
  attempts int not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index notification_outbox_pending on public.notification_outbox (created_at) where status = 'pending';

create or replace function public.notify_user(
  p_org uuid, p_user uuid, p_type text, p_title text, p_body text default '', p_link text default null, p_severity text default 'info')
returns uuid language plpgsql security definer set search_path = public as $$
declare v_pref public.notification_preferences%rowtype; v_id uuid; v_email boolean;
begin
  if not exists (select 1 from public.memberships where org_id = p_org and user_id = p_user and status = 'active') then
    return null;
  end if;
  select * into v_pref from public.notification_preferences where user_id = p_user and org_id = p_org and event_type = p_type;
  if found and not v_pref.in_app and not v_pref.email then return null; end if;
  v_email := case when found then v_pref.email else p_severity in ('warning','critical') end;
  insert into public.notifications (org_id, user_id, type, title, body, link, severity)
  values (p_org, p_user, p_type, p_title, p_body, p_link, p_severity) returning id into v_id;
  if v_email then
    insert into public.notification_outbox (org_id, user_id, notification_id) values (p_org, p_user, v_id);
  end if;
  return v_id;
end $$;

create or replace function public.notify_permission(
  p_org uuid, p_perm text, p_type text, p_title text, p_body text default '', p_link text default null, p_severity text default 'info')
returns int language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select distinct m.user_id from public.memberships m
           join public.role_permissions rp on rp.role_id = m.role_id and rp.org_id = m.org_id
           where m.org_id = p_org and m.status = 'active' and rp.permission_key = p_perm loop
    perform public.notify_user(p_org, r.user_id, p_type, p_title, p_body, p_link, p_severity);
    n := n + 1;
  end loop;
  return n;
end $$;

-- Workflow events fan out to the people who must act next.
create or replace function public.settlement_notify() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_doc public.doctors%rowtype; v_link text := '/settlements/' || new.id;
begin
  if new.status is not distinct from old.status then return new; end if;
  select * into v_doc from public.doctors where id = new.doctor_id;
  if new.status = 'pending_verification' then
    if v_doc.mr_user_id is not null then perform public.notify_user(new.org_id, v_doc.mr_user_id, 'settlement.pending_verification', 'Verify business for ' || v_doc.name, 'Settlement awaits your confirmation.', v_link, 'warning'); end if;
    if v_doc.asm_user_id is not null then perform public.notify_user(new.org_id, v_doc.asm_user_id, 'settlement.pending_verification', 'Verify business for ' || v_doc.name, 'Settlement awaits your confirmation.', v_link, 'warning'); end if;
  elsif new.status = 'verified' then
    perform public.notify_permission(new.org_id, 'settlements.approve', 'settlement.verified', 'Settlement ready for approval', v_doc.name, v_link, 'info');
  elsif new.status = 'approved' then
    perform public.notify_permission(new.org_id, 'settlements.authorise_payment', 'settlement.approved', 'Settlement awaiting payment authorisation', v_doc.name, v_link, 'info');
  elsif new.status = 'on_hold' then
    perform public.notify_permission(new.org_id, 'compliance.approve', 'settlement.on_hold', 'Settlement on hold', coalesce(new.hold_reason,''), v_link, 'critical');
  elsif new.status = 'paid' and new.created_by is not null then
    perform public.notify_user(new.org_id, new.created_by, 'settlement.paid', 'Settlement paid', v_doc.name, v_link, 'success');
  elsif new.status = 'draft' and old.status = 'pending_verification' and new.created_by is not null then
    perform public.notify_user(new.org_id, new.created_by, 'settlement.returned', 'Settlement returned for correction', v_doc.name, v_link, 'warning');
  end if;
  return new;
end $$;
create trigger settlements_zy_notify after update on public.settlements
for each row execute function public.settlement_notify();

create or replace function public.exception_notify() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.notify_permission(new.org_id, 'exceptions.resolve', 'exception.opened', 'New matching exception', coalesce(new.detail, new.kind), '/exceptions', 'warning');
  return new;
end $$;
create trigger exceptions_notify after insert on public.match_exceptions
for each row execute function public.exception_notify();

-- ---------- AI gateway ----------
create table public.ai_settings (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  strategy text not null default 'free_first' check (strategy in ('free_first','paid_only','free_only')),
  free_monthly_token_budget bigint check (free_monthly_token_budget is null or free_monthly_token_budget >= 0),
  paid_monthly_budget_usd numeric(12,2) not null default 50 check (paid_monthly_budget_usd >= 0),
  redact_pii boolean not null default true,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);

create table public.ai_model_configs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  label text not null,
  tier text not null check (tier in ('free','paid')),
  provider text not null check (provider in ('openrouter','anthropic','openai','google')),
  model text not null,
  api_key_encrypted text,          -- AES-GCM ciphertext written only by the server; never readable by clients
  priority int not null default 100,
  enabled boolean not null default true,
  max_output_tokens int not null default 1024 check (max_output_tokens between 16 and 32000),
  input_cost_per_mtok numeric(12,4) check (input_cost_per_mtok is null or input_cost_per_mtok >= 0),   -- USD, entered by the admin from the provider's price list
  output_cost_per_mtok numeric(12,4) check (output_cost_per_mtok is null or output_cost_per_mtok >= 0),
  created_at timestamptz not null default now(),
  unique (org_id, id)
);

create table public.ai_usage (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid,
  model_config_id uuid,
  provider text not null,
  model text not null,
  tier text not null check (tier in ('free','paid')),
  purpose text not null default 'general',
  prompt_tokens int not null default 0,
  completion_tokens int not null default 0,
  cost_usd numeric(12,6) not null default 0,
  status text not null check (status in ('ok','rate_limited','quota','error','skipped_budget')),
  error text,
  created_at timestamptz not null default now()
);
create index ai_usage_org_month on public.ai_usage (org_id, created_at);

create or replace function public.ai_usage_this_month(p_org uuid)
returns table (tier text, tokens bigint, cost_usd numeric)
language sql stable security definer set search_path = public as $$
  select u.tier, coalesce(sum(u.prompt_tokens + u.completion_tokens), 0)::bigint, coalesce(sum(u.cost_usd), 0)
  from public.ai_usage u
  where u.org_id = p_org and u.status = 'ok' and u.created_at >= date_trunc('month', now())
    and (public.has_permission(p_org, 'ai.view') or (select auth.uid()) is null)
  group by u.tier
$$;
