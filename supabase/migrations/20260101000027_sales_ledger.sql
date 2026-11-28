-- The sales ledger: every saved statement line that has a chemist, in one of three categories that the database keeps up to date by itself.
--   commissionable  the chemist is matched and has an approved doctor link in force on the sale date (counts in settlement)
--   no_doctor       the chemist is matched, but no doctor is linked to it (reporting only)
--   floating        the statement names a chemist that is not in the master (reporting only)
-- Lines waiting for a person (exceptions) and excluded lines are not in the ledger until they are decided.
-- A line moves between categories on its own when a doctor is linked or a chemist is added: nothing is copied, so nothing can go stale.

create index if not exists doctor_pharmacy_map_approved_idx on public.doctor_pharmacy_map (org_id, pharmacy_id) where status = 'approved';
create index if not exists statement_lines_file_idx on public.statement_lines (org_id, file_id);
create index if not exists statement_lines_date_idx on public.statement_lines (org_id, txn_date);

create or replace view public.sales_ledger with (security_invoker = true) as
select
  sl.id, sl.org_id, sl.file_id, sl.distributor_id, sl.txn_date, sl.doc_type,
  sl.pharmacy_id, sl.pharmacy_name_raw, sl.sku, sl.product_id, sl.quantity, sl.free_quantity, sl.value, sl.ptr_value,
  case
    when sl.match_status = 'floating' then 'floating'
    when exists (
      select 1 from public.doctor_pharmacy_map m
      where m.org_id = sl.org_id and m.pharmacy_id = sl.pharmacy_id and m.status = 'approved'
        and m.valid_from <= sl.txn_date and (m.valid_to is null or m.valid_to >= sl.txn_date)
    ) then 'commissionable'
    else 'no_doctor'
  end as category
from public.statement_lines sl
where sl.match_status in ('matched', 'floating');

-- Totals per category for a filter. Runs as the caller, so row level security decides what is counted.
create or replace function public.sales_ledger_totals(p_org uuid, p_from date default null, p_to date default null, p_dist uuid default null, p_file uuid default null)
returns table (category text, lines bigint, chemists bigint, value numeric)
language sql stable security invoker set search_path = public as $$
  select s.category, count(*), count(distinct coalesce(s.pharmacy_id::text, lower(btrim(s.pharmacy_name_raw)))), coalesce(sum(s.value), 0)
  from public.sales_ledger s
  where s.org_id = p_org
    and (p_from is null or s.txn_date >= p_from) and (p_to is null or s.txn_date <= p_to)
    and (p_dist is null or s.distributor_id = p_dist) and (p_file is null or s.file_id = p_file)
  group by s.category
$$;

grant select on public.sales_ledger to authenticated;
grant execute on function public.sales_ledger_totals(uuid, date, date, uuid, uuid) to authenticated;
