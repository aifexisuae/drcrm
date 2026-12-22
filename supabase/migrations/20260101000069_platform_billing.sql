-- =====================================================================
-- Platform billing: price plans, monthly bills and running costs.
-- Visible to the platform admin (with MFA) only. Organisation users have no access at all.
-- Tables have RLS on and no grants: everything goes through the functions below.
-- Only COUNTS cross from business data (active doctors, statements, AI spend).
-- =====================================================================
create table if not exists public.platform_price_plans (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  version int not null,
  plan_name text not null check (length(plan_name) between 2 and 80),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  effective_from date not null,
  tax_pct numeric(5,2) not null default 0 check (tax_pct between 0 and 100),
  platform_fee numeric(14,2) not null default 0 check (platform_fee >= 0),
  doctors_included int not null default 0 check (doctors_included >= 0),
  doctor_rate numeric(14,2) not null default 0 check (doctor_rate >= 0),
  statements_included int not null default 0 check (statements_included >= 0),
  statement_rate numeric(14,2) not null default 0 check (statement_rate >= 0),
  ai_markup_pct numeric(6,2) not null default 0 check (ai_markup_pct >= 0),
  usd_rate numeric(14,4) not null default 0 check (usd_rate >= 0),   -- 1 USD in the plan currency, used for AI pass-through
  setup_fee numeric(14,2) not null default 0 check (setup_fee >= 0),
  trial_months int not null default 0 check (trial_months between 0 and 24),
  due_days int not null default 15 check (due_days between 0 and 180),
  prorate boolean not null default true,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (org_id, version)
);

create table if not exists public.platform_bills (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete restrict,
  month date not null check (month = date_trunc('month', month)::date),
  status text not null default 'draft' check (status in ('draft','finalised','paid')),
  plan_id uuid not null references public.platform_price_plans(id),
  currency text not null,
  doctors int not null,
  statements int not null,
  ai_usd numeric(14,6) not null default 0,
  lines jsonb not null default '[]',
  adjustments jsonb not null default '[]',
  tax_pct numeric(5,2) not null,
  subtotal numeric(14,2) not null,
  tax numeric(14,2) not null,
  total numeric(14,2) not null,
  calculated_at timestamptz not null default now(),
  finalised_at timestamptz,
  due_date date,
  paid_at timestamptz,
  paid_ref text,
  unique (org_id, month)
);

create table if not exists public.platform_costs (
  month date primary key check (month = date_trunc('month', month)::date),
  items jsonb not null default '{}',   -- USD amounts for hosting and database
  rates jsonb not null default '{}',   -- INR for 1 USD and 1 AED
  updated_at timestamptz not null default now(),
  updated_by uuid
);

alter table public.platform_price_plans enable row level security;
alter table public.platform_bills enable row level security;
alter table public.platform_costs enable row level security;
revoke all on public.platform_price_plans, public.platform_bills, public.platform_costs from public, anon, authenticated;

create or replace function public.platform_require_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Platform admin with MFA required' using errcode = '42501'; end if;
end $$;

-- Counts for one month (India time). AI spend counts only calls that ran on the platform's own key.
create or replace function public.platform_billing_usage(p_month date)
returns table (org_id uuid, name text, status text, currency text, country text, created_at timestamptz, doctors int, statements int, ai_usd numeric)
language plpgsql stable security definer set search_path = public as $$
declare v_from timestamptz; v_to timestamptz;
begin
  perform public.platform_require_admin();
  v_from := date_trunc('month', p_month::timestamp) at time zone 'Asia/Kolkata';
  v_to := (date_trunc('month', p_month::timestamp) + interval '1 month') at time zone 'Asia/Kolkata';
  return query
    select o.id, o.name, o.status, o.reporting_currency, o.country, o.created_at,
      (select count(*)::int from public.doctors d where d.org_id = o.id and d.active and d.created_at < v_to),
      (select count(*)::int from public.statement_files f where f.org_id = o.id and f.status in ('extracted','needs_review') and f.created_at >= v_from and f.created_at < v_to),
      (select coalesce(sum(u.cost_usd), 0) from public.ai_usage u join public.ai_model_configs c on c.id = u.model_config_id and c.org_id = u.org_id
        where u.org_id = o.id and u.status = 'ok' and c.api_key_encrypted is null and u.created_at >= v_from and u.created_at < v_to)
    from public.organizations o order by o.name;
end $$;

create or replace function public.platform_plans(p_org uuid default null)
returns setof public.platform_price_plans language plpgsql stable security definer set search_path = public as $$
begin
  perform public.platform_require_admin();
  return query select * from public.platform_price_plans p where p_org is null or p.org_id = p_org order by p.org_id, p.version desc;
end $$;

-- A plan is never edited: each save is a new version, so old bills stay explainable.
create or replace function public.platform_save_plan(p_org uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare r public.platform_price_plans; v_id uuid;
begin
  perform public.platform_require_admin();
  perform pg_advisory_xact_lock(hashtext('plan' || p_org::text));
  r := jsonb_populate_record(null::public.platform_price_plans, p - 'id' - 'org_id' - 'version' - 'created_by' - 'created_at');
  insert into public.platform_price_plans (org_id, version, plan_name, currency, effective_from, tax_pct, platform_fee, doctors_included, doctor_rate,
    statements_included, statement_rate, ai_markup_pct, usd_rate, setup_fee, trial_months, due_days, prorate, created_by)
  values (p_org, (select coalesce(max(version), 0) + 1 from public.platform_price_plans where org_id = p_org), r.plan_name, r.currency, r.effective_from,
    r.tax_pct, r.platform_fee, r.doctors_included, r.doctor_rate, r.statements_included, r.statement_rate, r.ai_markup_pct, r.usd_rate,
    r.setup_fee, r.trial_months, r.due_days, r.prorate, (select auth.uid()))
  returning id into v_id;
  -- org_id is null on purpose: the organisation's own users can read their audit log, and prices are not theirs to see there.
  perform public.audit_write(null, 'platform.plan_saved', 'platform_price_plans', v_id::text, jsonb_build_object('org', p_org));
  return v_id;
end $$;

create or replace function public.platform_bills_list(p_month date default null, p_org uuid default null)
returns setof public.platform_bills language plpgsql stable security definer set search_path = public as $$
begin
  perform public.platform_require_admin();
  return query select * from public.platform_bills b where (p_month is null or b.month = p_month) and (p_org is null or b.org_id = p_org) order by b.month desc;
end $$;

-- Insert or refresh a DRAFT. A finalised or paid bill is never changed.
create or replace function public.platform_save_bill(p_org uuid, p_month date, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare r public.platform_bills; v_id uuid;
begin
  perform public.platform_require_admin();
  r := jsonb_populate_record(null::public.platform_bills, p);
  insert into public.platform_bills as b (org_id, month, plan_id, currency, doctors, statements, ai_usd, lines, adjustments, tax_pct, subtotal, tax, total)
  select p_org, p_month, r.plan_id, r.currency, r.doctors, r.statements, r.ai_usd, r.lines, r.adjustments, r.tax_pct, r.subtotal, r.tax, r.total
   where exists (select 1 from public.platform_price_plans pp where pp.id = r.plan_id and pp.org_id = p_org)
  on conflict (org_id, month) do update set plan_id = excluded.plan_id, currency = excluded.currency, doctors = excluded.doctors,
    statements = excluded.statements, ai_usd = excluded.ai_usd, lines = excluded.lines, adjustments = excluded.adjustments,
    tax_pct = excluded.tax_pct, subtotal = excluded.subtotal, tax = excluded.tax, total = excluded.total, calculated_at = now()
    where b.status = 'draft'
  returning id into v_id;
  if v_id is null then raise exception 'This bill is finalised, or the price plan does not belong to this organisation'; end if;
  return v_id;
end $$;

create or replace function public.platform_set_bill_status(p_id uuid, p_status text, p_ref text default null) returns void
language plpgsql security definer set search_path = public as $$
declare b public.platform_bills;
begin
  perform public.platform_require_admin();
  select * into b from public.platform_bills where id = p_id for update;
  if not found then raise exception 'No such bill'; end if;
  if b.status = 'draft' and p_status = 'finalised' then
    update public.platform_bills set status = 'finalised', finalised_at = now(),
      due_date = (now() at time zone 'Asia/Kolkata')::date + (select due_days from public.platform_price_plans where id = b.plan_id)
     where id = p_id;
  elsif b.status = 'finalised' and p_status = 'paid' then
    update public.platform_bills set status = 'paid', paid_at = now(), paid_ref = left(p_ref, 120) where id = p_id;
  else
    raise exception 'A % bill cannot be marked %', b.status, p_status;
  end if;
  perform public.audit_write(null, 'platform.bill_' || p_status, 'platform_bills', p_id::text,
    jsonb_build_object('org', b.org_id, 'month', b.month, 'total', b.total, 'currency', b.currency));
end $$;

create or replace function public.platform_cost(p_month date)
returns setof public.platform_costs language plpgsql stable security definer set search_path = public as $$
begin
  perform public.platform_require_admin();
  -- the latest month on or before the one asked for, so figures carry forward until they change
  return query select * from public.platform_costs c where c.month <= p_month order by c.month desc limit 1;
end $$;

create or replace function public.platform_save_cost(p_month date, p_items jsonb, p_rates jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.platform_require_admin();
  insert into public.platform_costs (month, items, rates, updated_by) values (p_month, p_items, p_rates, (select auth.uid()))
  on conflict (month) do update set items = excluded.items, rates = excluded.rates, updated_at = now(), updated_by = excluded.updated_by;
  perform public.audit_write(null, 'platform.cost_saved', 'platform_costs', p_month::text, '{}'::jsonb);
end $$;

do $$ declare f text; begin
  foreach f in array array['platform_require_admin()','platform_billing_usage(date)','platform_plans(uuid)','platform_save_plan(uuid, jsonb)',
    'platform_bills_list(date, uuid)','platform_save_bill(uuid, date, jsonb)','platform_set_bill_status(uuid, text, text)',
    'platform_cost(date)','platform_save_cost(date, jsonb, jsonb)'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
