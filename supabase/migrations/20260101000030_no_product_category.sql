-- Category D of the sales ledger: a line whose product is not in the product list and was left out of the calculation on purpose.
-- Reporting only. It is saved with the chemist, the product as printed, the quantity and the value printed on the statement, and it is replaced
-- by a normal line when the product is added and the statement is extracted again.
alter table public.statement_lines drop constraint if exists statement_lines_match_status_check;
alter table public.statement_lines add constraint statement_lines_match_status_check
  check (match_status in ('pending','matched','exception','excluded','floating','no_product'));
create index if not exists statement_lines_no_product_idx on public.statement_lines (org_id, distributor_id, pharmacy_name_raw) where match_status = 'no_product';

create or replace view public.sales_ledger with (security_invoker = true) as
select
  sl.id, sl.org_id, sl.file_id, sl.distributor_id, sl.txn_date, sl.doc_type,
  sl.pharmacy_id, sl.pharmacy_name_raw, sl.sku, sl.product_id, sl.quantity, sl.free_quantity, sl.value, sl.ptr_value,
  case
    when sl.match_status = 'no_product' then 'no_product'
    when sl.match_status = 'floating' then 'floating'
    when exists (
      select 1 from public.doctor_pharmacy_map m
      where m.org_id = sl.org_id and m.pharmacy_id = sl.pharmacy_id and m.status = 'approved'
        and m.valid_from <= sl.txn_date and (m.valid_to is null or m.valid_to >= sl.txn_date)
    ) then 'commissionable'
    else 'no_doctor'
  end as category
from public.statement_lines sl
where sl.match_status in ('matched', 'floating', 'no_product');

-- The distributor report's "unmatched" column must not pick up the left-out products.
create or replace function public.report_distributor_months(p_org uuid, p_from date, p_to date)
returns table(distributor_id uuid, name text, month text, lines bigint, invoiced numeric, returns numeric, net numeric, unmatched numeric, floating numeric)
language sql stable security invoker set search_path = public as $$
  select l.distributor_id, coalesce(d.name, ''), to_char(l.txn_date, 'YYYY-MM'), count(*),
         coalesce(sum(case when l.doc_type = 'invoice' then l.value else 0 end), 0),
         coalesce(sum(case when l.doc_type <> 'invoice' then -l.value else 0 end), 0),
         coalesce(sum(l.value), 0),
         coalesce(sum(case when l.match_status not in ('floating', 'matched', 'no_product') then l.value else 0 end), 0),
         coalesce(sum(case when l.match_status = 'floating' then l.value else 0 end), 0)
  from statement_lines l left join distributors d on d.id = l.distributor_id
  where l.org_id = p_org and l.txn_date >= p_from and l.txn_date <= p_to
  group by l.distributor_id, d.name, to_char(l.txn_date, 'YYYY-MM')
$$;
