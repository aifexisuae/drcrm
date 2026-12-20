-- Sales attribution: credits each sales line to a doctor and an MR, without changing any sale, settlement or commission.
-- Additive: one view, three functions. Nothing existing is altered. Run migration 65 first.
--
-- For every line of the sales ledger:
--   doctor = the approved chemist-to-doctor mapping valid on the sale date (a mapping for one product only counts for that product)
--   MR     = the MR linked to BOTH that doctor and that product on the sale date (the database allows only one)
-- Result (column "attribution"):
--   mr_attributed   doctor and MR found
--   mr_unallocated  doctor found, no MR linked for that product: the doctor is still credited, no MR is
--   shared_chemist  the chemist is mapped to more than one doctor for that product: left out of MR totals until a split method is chosen
--   floating / no_product / no_doctor   as in the sales ledger today
-- The three groups mr_attributed + mr_unallocated + shared_chemist + no_doctor + floating + no_product add up to every ledger line.

create or replace function public.mr_for(p_org uuid, p_doctor uuid, p_product uuid, p_date date)
returns uuid language sql stable security definer set search_path = public as $$
  select dm.mr_id
    from public.doctor_mrs dm
    join public.product_mrs pm on pm.org_id = dm.org_id and pm.mr_id = dm.mr_id and pm.product_id = p_product
         and pm.valid_from <= p_date and (pm.valid_to is null or pm.valid_to >= p_date)
   where dm.org_id = p_org and dm.doctor_id = p_doctor
     and dm.valid_from <= p_date and (dm.valid_to is null or dm.valid_to >= p_date)
     and public.has_permission(p_org, 'statements.view')
   limit 1
$$;
revoke execute on function public.mr_for(uuid, uuid, uuid, date) from public, anon;
grant execute on function public.mr_for(uuid, uuid, uuid, date) to authenticated;

create or replace view public.sales_attribution with (security_invoker = true) as
select l.*, dd.doctor_id, coalesce(dd.n, 0) as doctor_count, mm.mr_id,
  case
    when l.category in ('floating', 'no_product', 'no_doctor') then l.category
    when coalesce(dd.n, 0) = 0 then 'no_doctor'
    when dd.n > 1 then 'shared_chemist'
    when mm.mr_id is null then 'mr_unallocated'
    else 'mr_attributed'
  end as attribution
from public.sales_ledger l
left join lateral (
  select count(distinct m.doctor_id)::int as n, (array_agg(m.doctor_id))[1] as doctor_id
    from public.doctor_pharmacy_map m
   where m.org_id = l.org_id and m.pharmacy_id = l.pharmacy_id and m.status = 'approved'
     and m.valid_from <= l.txn_date and (m.valid_to is null or m.valid_to >= l.txn_date)
     and (m.product_id is null or m.product_id = l.product_id)
) dd on l.category = 'commissionable'
left join lateral (select public.mr_for(l.org_id, dd.doctor_id, l.product_id, l.txn_date) as mr_id) mm on dd.n = 1;
grant select on public.sales_attribution to authenticated;

-- Lines, chemists and value (returns count as negative) per attribution group, for a period and optional distributor.
create or replace function public.attribution_totals(p_org uuid, p_from date default null, p_to date default null, p_dist uuid default null)
returns table (attribution text, lines bigint, value numeric)
language sql stable security invoker set search_path = public as $$
  select s.attribution, count(*), coalesce(sum(s.value), 0)
    from public.sales_attribution s
   where s.org_id = p_org
     and (p_from is null or s.txn_date >= p_from) and (p_to is null or s.txn_date <= p_to)
     and (p_dist is null or s.distributor_id = p_dist)
   group by s.attribution
$$;
grant execute on function public.attribution_totals(uuid, date, date, uuid) to authenticated;

-- The MR-unallocated list: one row per doctor and product, with what to fix.
create or replace function public.mr_unallocated_summary(p_org uuid, p_from date default null, p_to date default null)
returns table (doctor_id uuid, product_id uuid, lines bigint, quantity numeric, value numeric, first_date date, last_date date)
language sql stable security invoker set search_path = public as $$
  select s.doctor_id, s.product_id, count(*), coalesce(sum(s.quantity), 0), coalesce(sum(s.value), 0), min(s.txn_date), max(s.txn_date)
    from public.sales_attribution s
   where s.org_id = p_org and s.attribution = 'mr_unallocated'
     and (p_from is null or s.txn_date >= p_from) and (p_to is null or s.txn_date <= p_to)
   group by s.doctor_id, s.product_id
   order by 5 desc
   limit 2000
$$;
grant execute on function public.mr_unallocated_summary(uuid, date, date) to authenticated;
