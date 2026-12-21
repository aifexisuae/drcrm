-- MR performance: monthly MR product targets, and read-only functions that total MR-attributed sales.
-- Additive: one new table (targets) and functions that only read. No sale, settlement or commission rule changes. Run migration 66 first.
--
-- Only MR-attributed sales count (a doctor and an MR were both found; see migration 66). Value is net: returns are negative lines.
-- p_free  = also count free quantity in the quantity figures (default off, a client decision)
-- p_returns = returns reduce the figures (default on; off leaves return lines out)
-- Allowed for people who hold both mrs.view and statements.view.

create table public.mr_targets (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  mr_id uuid not null,
  product_id uuid not null,
  month date not null check (month = date_trunc('month', month)::date),
  target_value numeric(18,2) check (target_value is null or target_value >= 0),
  target_qty numeric(18,2) check (target_qty is null or target_qty >= 0),
  created_at timestamptz not null default now(),
  version int not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check (target_value is not null or target_qty is not null),
  foreign key (org_id, mr_id) references public.mrs (org_id, id),
  foreign key (org_id, product_id) references public.products (org_id, id),
  unique (org_id, id),
  unique (org_id, mr_id, product_id, month)
);
alter table public.mr_targets enable row level security;
grant select, insert, update, delete on public.mr_targets to authenticated;
create policy mr_targets_select on public.mr_targets for select to authenticated using (public.has_permission(org_id, 'mrs.view'));
create policy mr_targets_insert on public.mr_targets for insert to authenticated with check (public.has_permission(org_id, 'mrs.manage'));
create policy mr_targets_update on public.mr_targets for update to authenticated using (public.has_permission(org_id, 'mrs.manage')) with check (public.has_permission(org_id, 'mrs.manage'));
create policy mr_targets_delete on public.mr_targets for delete to authenticated using (public.has_permission(org_id, 'mrs.manage'));
create trigger mr_targets_org_fixed before update on public.mr_targets for each row execute function public.forbid_org_change();
create trigger mr_targets_version_bump before update on public.mr_targets for each row execute function public.master_version_bump();
create trigger mr_targets_zz_audit after insert or update or delete on public.mr_targets for each row execute function public.audit_row_change();

create or replace function public.mr_perf_check(p_org uuid) returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.has_permission(p_org, 'mrs.view') and public.has_permission(p_org, 'statements.view')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
end $$;
revoke execute on function public.mr_perf_check(uuid) from public, anon;

-- One row per MR for the period: what the MR sold, the target for the same months, the last two months for growth.
create or replace function public.mr_performance(p_org uuid, p_from date, p_to date, p_dist uuid default null, p_free boolean default false, p_returns boolean default true)
returns table (mr_id uuid, quantity numeric, value numeric, lines bigint, doctors bigint, target_value numeric, target_qty numeric, last_month_value numeric, prev_month_value numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.mr_perf_check(p_org);
  return query
  with s as (
    select a.mr_id, a.doctor_id, a.txn_date, a.value, a.quantity + case when p_free then coalesce(a.free_quantity, 0) else 0 end as qty
      from public.sales_attribution a
     where a.org_id = p_org and a.attribution = 'mr_attributed'
       and a.txn_date >= p_from and a.txn_date <= p_to
       and (p_dist is null or a.distributor_id = p_dist)
       and (p_returns or a.doc_type <> 'return')
  ), t as (
    select x.mr_id, sum(x.target_value) tv, sum(x.target_qty) tq
      from public.mr_targets x
     where x.org_id = p_org and x.month >= date_trunc('month', p_from)::date and x.month <= date_trunc('month', p_to)::date
     group by x.mr_id
  ), g as (
    select s.mr_id, coalesce(sum(s.qty), 0) q, coalesce(sum(s.value), 0) v, count(*) n, count(distinct s.doctor_id) d,
           coalesce(sum(s.value) filter (where date_trunc('month', s.txn_date) = date_trunc('month', p_to)), 0) lm,
           coalesce(sum(s.value) filter (where date_trunc('month', s.txn_date) = date_trunc('month', p_to) - interval '1 month'), 0) pm
      from s group by s.mr_id
  )
  select m.id, coalesce(g.q, 0), coalesce(g.v, 0), coalesce(g.n, 0), coalesce(g.d, 0), t.tv, t.tq, coalesce(g.lm, 0), coalesce(g.pm, 0)
    from public.mrs m left join g on g.mr_id = m.id left join t on t.mr_id = m.id
   where m.org_id = p_org and (g.mr_id is not null or t.mr_id is not null or m.active)
   order by 3 desc;
end $$;
grant execute on function public.mr_performance(uuid, date, date, uuid, boolean, boolean) to authenticated;

-- Per MR and month (p_mr null = every MR): quantity, value and target. Months with no sales are included.
create or replace function public.mr_performance_months(p_org uuid, p_from date, p_to date, p_mr uuid default null, p_dist uuid default null, p_free boolean default false, p_returns boolean default true)
returns table (mr_id uuid, month date, quantity numeric, value numeric, target_value numeric, target_qty numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.mr_perf_check(p_org);
  return query
  with s as (
    select a.mr_id, date_trunc('month', a.txn_date)::date mo, sum(a.value) v, sum(a.quantity + case when p_free then coalesce(a.free_quantity, 0) else 0 end) q
      from public.sales_attribution a
     where a.org_id = p_org and a.attribution = 'mr_attributed' and a.txn_date >= p_from and a.txn_date <= p_to
       and (p_mr is null or a.mr_id = p_mr) and (p_dist is null or a.distributor_id = p_dist) and (p_returns or a.doc_type <> 'return')
     group by 1, 2
  ), t as (
    select x.mr_id, x.month mo, sum(x.target_value) tv, sum(x.target_qty) tq
      from public.mr_targets x
     where x.org_id = p_org and (p_mr is null or x.mr_id = p_mr) and x.month >= date_trunc('month', p_from)::date and x.month <= date_trunc('month', p_to)::date
     group by 1, 2
  )
  select coalesce(s.mr_id, t.mr_id), coalesce(s.mo, t.mo), coalesce(s.q, 0), coalesce(s.v, 0), t.tv, t.tq
    from s full join t on t.mr_id = s.mr_id and t.mo = s.mo
   order by 1, 2;
end $$;
grant execute on function public.mr_performance_months(uuid, date, date, uuid, uuid, boolean, boolean) to authenticated;

-- One MR broken down by doctor, product, territory, chemist or distributor.
create or replace function public.mr_performance_breakdown(p_org uuid, p_mr uuid, p_from date, p_to date, p_dim text, p_dist uuid default null, p_free boolean default false, p_returns boolean default true)
returns table (key text, label text, extra text, quantity numeric, value numeric, lines bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.mr_perf_check(p_org);
  if p_dim not in ('doctor', 'product', 'territory', 'chemist', 'distributor') then raise exception 'unsupported breakdown' using errcode = '22023'; end if;
  return query
  select case p_dim when 'doctor' then a.doctor_id::text when 'product' then a.product_id::text when 'territory' then coalesce(nullif(btrim(d.territory), ''), '—')
                    when 'chemist' then a.pharmacy_id::text else a.distributor_id::text end,
         case p_dim when 'doctor' then d.name when 'product' then pr.name when 'territory' then coalesce(nullif(btrim(d.territory), ''), 'No territory')
                    when 'chemist' then ph.registered_name else di.name end,
         case p_dim when 'doctor' then d.territory when 'chemist' then d.name else null end,
         coalesce(sum(a.quantity + case when p_free then coalesce(a.free_quantity, 0) else 0 end), 0), coalesce(sum(a.value), 0), count(*)
    from public.sales_attribution a
    left join public.doctors d on d.id = a.doctor_id
    left join public.products pr on pr.id = a.product_id
    left join public.pharmacies ph on ph.id = a.pharmacy_id
    left join public.distributors di on di.id = a.distributor_id
   where a.org_id = p_org and a.attribution = 'mr_attributed' and a.mr_id = p_mr and a.txn_date >= p_from and a.txn_date <= p_to
     and (p_dist is null or a.distributor_id = p_dist) and (p_returns or a.doc_type <> 'return')
   group by 1, 2, 3
   order by 5 desc
   limit 1000;
end $$;
grant execute on function public.mr_performance_breakdown(uuid, uuid, date, date, text, uuid, boolean, boolean) to authenticated;

-- Target against actual for one MR, by product.
create or replace function public.mr_target_vs_actual(p_org uuid, p_mr uuid, p_from date, p_to date, p_dist uuid default null, p_free boolean default false, p_returns boolean default true)
returns table (product_id uuid, product_name text, target_value numeric, target_qty numeric, actual_value numeric, actual_qty numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.mr_perf_check(p_org);
  return query
  with s as (
    select a.product_id, sum(a.value) v, sum(a.quantity + case when p_free then coalesce(a.free_quantity, 0) else 0 end) q
      from public.sales_attribution a
     where a.org_id = p_org and a.attribution = 'mr_attributed' and a.mr_id = p_mr and a.txn_date >= p_from and a.txn_date <= p_to
       and (p_dist is null or a.distributor_id = p_dist) and (p_returns or a.doc_type <> 'return')
     group by 1
  ), t as (
    select x.product_id, sum(x.target_value) tv, sum(x.target_qty) tq
      from public.mr_targets x
     where x.org_id = p_org and x.mr_id = p_mr and x.month >= date_trunc('month', p_from)::date and x.month <= date_trunc('month', p_to)::date
     group by 1
  )
  select coalesce(s.product_id, t.product_id), pr.name, t.tv, t.tq, coalesce(s.v, 0), coalesce(s.q, 0)
    from s full join t on t.product_id = s.product_id
    join public.products pr on pr.id = coalesce(s.product_id, t.product_id)
   order by 5 desc;
end $$;
grant execute on function public.mr_target_vs_actual(uuid, uuid, date, date, uuid, boolean, boolean) to authenticated;
revoke execute on function public.mr_performance(uuid, date, date, uuid, boolean, boolean), public.mr_performance_months(uuid, date, date, uuid, uuid, boolean, boolean),
  public.mr_performance_breakdown(uuid, uuid, date, date, text, uuid, boolean, boolean), public.mr_target_vs_actual(uuid, uuid, date, date, uuid, boolean, boolean) from public, anon;
