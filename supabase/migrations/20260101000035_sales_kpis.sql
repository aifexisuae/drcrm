-- The sales measures, defined once. Screens, exports and the AI assistant all read these functions, so a number means the same everywhere.
-- Definitions:
--   Net sales      = invoices minus returns, credit notes and cancellations (returns are stored as negative values), from the sales ledger, by transaction date.
--   Active chemist = a chemist with at least one ledger line in the month.   New chemist = active, with no line before that month.
--   Lapsed chemist = bought in the previous three months, nothing this month.
--   ABC class      = chemists ranked by net sales in the period: A = the first 80% of sales, B = the next 15%, C = the last 5%.
-- All functions run as the caller, so row level security decides what each person can see.

create table public.sales_targets (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  month date not null check (month = date_trunc('month', month)::date),
  distributor_id uuid,
  amount numeric(18,2) not null check (amount >= 0),
  created_at timestamptz not null default now(),
  foreign key (org_id, distributor_id) references public.distributors(org_id, id) on delete cascade
);
create unique index sales_targets_uq on public.sales_targets (org_id, month, coalesce(distributor_id, '00000000-0000-0000-0000-000000000000'::uuid));
alter table public.sales_targets enable row level security;
revoke all on public.sales_targets from anon, authenticated;
grant select on public.sales_targets to authenticated;
create policy sales_targets_select on public.sales_targets for select to authenticated using (public.has_permission(org_id, 'statements.view'));
create trigger sales_targets_zz_audit after insert or update or delete on public.sales_targets for each row execute function public.audit_row_change();

-- Sets (or, with a blank amount, clears) the target for a month; distributor null = the whole organisation.
create or replace function public.save_sales_target(p_org uuid, p_month date, p_dist uuid, p_amount numeric) returns void
language plpgsql security definer set search_path = public as $$
declare m date := date_trunc('month', p_month)::date;
begin
  if not public.has_permission(p_org, 'distributors.manage') then raise exception 'You do not have permission to change sales targets.' using errcode = '42501'; end if;
  if p_dist is not null and not exists (select 1 from public.distributors where id = p_dist and org_id = p_org) then raise exception 'Distributor not found.' using errcode = 'P0002'; end if;
  if p_amount is null then
    delete from public.sales_targets where org_id = p_org and month = m and distributor_id is not distinct from p_dist;
  else
    if p_amount < 0 then raise exception 'A target cannot be negative.'; end if;
    insert into public.sales_targets (org_id, month, distributor_id, amount) values (p_org, m, p_dist, p_amount)
    on conflict (org_id, month, coalesce(distributor_id, '00000000-0000-0000-0000-000000000000'::uuid)) do update set amount = excluded.amount;
  end if;
end $$;
revoke execute on function public.save_sales_target(uuid, date, uuid, numeric) from public, anon;
grant execute on function public.save_sales_target(uuid, date, uuid, numeric) to authenticated;

-- One row of headline measures for a month (optionally one distributor).
create or replace function public.kpi_overview(p_org uuid, p_month date, p_dist uuid default null)
returns table (net numeric, returns numeric, lines bigint, prev_month numeric, prev_year numeric, ytd numeric, prev_ytd numeric,
               active_chemists bigint, new_chemists bigint, lapsed_chemists bigint, top10_share numeric, target numeric)
language sql stable security invoker set search_path = public as $$
  with p as (select date_trunc('month', p_month)::date as m),
  l as (
    select s.txn_date, s.value, s.doc_type, coalesce(s.pharmacy_id::text, lower(btrim(s.pharmacy_name_raw))) as k
      from public.sales_ledger s, p
     where s.org_id = p_org and (p_dist is null or s.distributor_id = p_dist)
       and s.txn_date >= (date_trunc('year', p.m) - interval '1 year')::date and s.txn_date < (p.m + interval '1 month')::date
  ),
  cur as (select * from l, p where l.txn_date >= p.m),
  firsts as (
    select s.k from (
      select coalesce(s2.pharmacy_id::text, lower(btrim(s2.pharmacy_name_raw))) as k
        from public.sales_ledger s2, p where s2.org_id = p_org and (p_dist is null or s2.distributor_id = p_dist) and s2.txn_date < p.m
    ) s group by s.k
  ),
  bychem as (select k, sum(value) v from cur group by k),
  top10 as (select coalesce(sum(v), 0) v from (select v from bychem order by v desc limit 10) t),
  t as (
    select (select st.amount from public.sales_targets st, p where st.org_id = p_org and st.month = p.m and st.distributor_id is not distinct from p_dist) as amount
  )
  select
    coalesce((select sum(value) from cur), 0),
    coalesce((select sum(-value) from cur where doc_type <> 'invoice'), 0),
    (select count(*) from cur),
    coalesce((select sum(value) from l, p where l.txn_date >= (p.m - interval '1 month')::date and l.txn_date < p.m), 0),
    coalesce((select sum(value) from l, p where l.txn_date >= (p.m - interval '1 year')::date and l.txn_date < (p.m - interval '11 months')::date), 0),
    coalesce((select sum(value) from l, p where l.txn_date >= date_trunc('year', p.m)::date and l.txn_date < (p.m + interval '1 month')::date), 0),
    coalesce((select sum(value) from l, p where l.txn_date >= (date_trunc('year', p.m) - interval '1 year')::date and l.txn_date < (p.m - interval '11 months')::date), 0),
    (select count(*) from bychem),
    (select count(*) from bychem b where not exists (select 1 from firsts f where f.k = b.k)),
    (select count(distinct l.k) from l, p where l.txn_date >= (p.m - interval '3 months')::date and l.txn_date < p.m and not exists (select 1 from bychem b where b.k = l.k)),
    case when (select sum(v) from bychem) > 0 then round((select v from top10) / (select sum(v) from bychem) * 100, 1) else 0 end,
    (select amount from t)
$$;

-- The last N months of net sales and active chemists, oldest first, with empty months included.
create or replace function public.kpi_trend(p_org uuid, p_months int default 12, p_dist uuid default null, p_end date default current_date)
returns table (month date, net numeric, chemists bigint, target numeric)
language sql stable security invoker set search_path = public as $$
  with months as (
    select (date_trunc('month', p_end)::date - (g * interval '1 month'))::date as m from generate_series(0, greatest(least(p_months, 36), 1) - 1) g
  )
  select m.m,
         coalesce((select sum(s.value) from public.sales_ledger s where s.org_id = p_org and (p_dist is null or s.distributor_id = p_dist) and s.txn_date >= m.m and s.txn_date < (m.m + interval '1 month')::date), 0),
         (select count(distinct coalesce(s.pharmacy_id::text, lower(btrim(s.pharmacy_name_raw)))) from public.sales_ledger s where s.org_id = p_org and (p_dist is null or s.distributor_id = p_dist) and s.txn_date >= m.m and s.txn_date < (m.m + interval '1 month')::date),
         (select st.amount from public.sales_targets st where st.org_id = p_org and st.month = m.m and st.distributor_id is not distinct from p_dist)
    from months m order by m.m
$$;

-- Chemists ranked by net sales in a period, with share, running share and ABC class.
create or replace function public.kpi_chemists(p_org uuid, p_from date, p_to date, p_dist uuid default null, p_limit int default 25)
returns table (rank bigint, pharmacy_id uuid, name text, value numeric, share numeric, cum_share numeric, abc text, chemists_total bigint)
language sql stable security invoker set search_path = public as $$
  with agg as (
    select coalesce(s.pharmacy_id::text, lower(btrim(s.pharmacy_name_raw))) as k, max(s.pharmacy_id::text)::uuid as pid, max(s.pharmacy_name_raw) as raw, sum(s.value) as v
      from public.sales_ledger s
     where s.org_id = p_org and s.txn_date >= p_from and s.txn_date <= p_to and (p_dist is null or s.distributor_id = p_dist)
     group by 1
  ), tot as (select sum(v) as t, count(*) as n from agg where v > 0),
  ranked as (
    select a.*, row_number() over (order by a.v desc, a.k) as rk, sum(a.v) over (order by a.v desc, a.k) as running from agg a where a.v > 0
  )
  select r.rk, r.pid, coalesce(ph.registered_name, r.raw), r.v,
         round(r.v / tot.t * 100, 1), round(r.running / tot.t * 100, 1),
         case when (r.running - r.v) / tot.t < 0.80 then 'A' when (r.running - r.v) / tot.t < 0.95 then 'B' else 'C' end,
         tot.n
    from ranked r cross join tot left join public.pharmacies ph on ph.id = r.pid and ph.org_id = p_org
   order by r.rk limit least(greatest(p_limit, 1), 500)
$$;

-- Net sales split by distributor, product or ledger category for a period.
create or replace function public.kpi_split(p_org uuid, p_from date, p_to date, p_by text, p_dist uuid default null)
returns table (id uuid, label text, value numeric, share numeric, lines bigint)
language plpgsql stable security invoker set search_path = public as $$
begin
  if p_by not in ('distributor', 'product', 'category') then raise exception 'Split by distributor, product or category.'; end if;
  return query
  with agg as (
    select case p_by when 'distributor' then s.distributor_id when 'product' then s.product_id else null end as gid,
           case p_by when 'category' then s.category else null end as cat,
           sum(s.value) as v, count(*) as n
      from public.sales_ledger s
     where s.org_id = p_org and s.txn_date >= p_from and s.txn_date <= p_to and (p_dist is null or s.distributor_id = p_dist)
     group by 1, 2
  ), tot as (select sum(v) as t from agg)
  select a.gid,
         case p_by when 'distributor' then coalesce(d.name, 'Unknown') when 'product' then case when a.gid is null then 'Not in product list' else coalesce(pr.name, 'Product') end
                   else case a.cat when 'commissionable' then 'A  Commissionable' when 'no_doctor' then 'B  Chemist, no doctor' when 'floating' then 'C  Floating' else 'D  Product not in list' end end,
         a.v, case when tot.t > 0 then round(a.v / tot.t * 100, 1) else 0 end, a.n
    from agg a cross join tot
    left join public.distributors d on p_by = 'distributor' and d.id = a.gid and d.org_id = p_org
    left join public.products pr on p_by = 'product' and pr.id = a.gid and pr.org_id = p_org
   order by a.v desc;
end $$;

revoke execute on function public.kpi_overview(uuid, date, uuid), public.kpi_trend(uuid, int, uuid, date), public.kpi_chemists(uuid, date, date, uuid, int), public.kpi_split(uuid, date, date, text, uuid) from public, anon;
grant execute on function public.kpi_overview(uuid, date, uuid), public.kpi_trend(uuid, int, uuid, date), public.kpi_chemists(uuid, date, date, uuid, int), public.kpi_split(uuid, date, date, text, uuid) to authenticated;
