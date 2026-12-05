-- Every sales line now keeps the same fields, whatever the statement looked like: the product as the distributor printed it, the free quantity and the rate.
-- Additive. Free quantity already existed on the line (stock-and-sale statements); the other two are new. The holding table gets the same columns,
-- because publishing copies every column by name. Run migrations 1 to 43 first. Lines already saved keep these empty until their statement is extracted again.

alter table public.statement_lines
  add column if not exists product_raw text,
  add column if not exists rate        numeric(18,4);
alter table public.statement_lines_stage
  add column if not exists product_raw text,
  add column if not exists rate        numeric(18,4);

-- The sales ledger gets the three fields at the end (a view can only gain columns at the end). Same rows and same category rule as migration 30.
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
  end as category,
  sl.product_raw, sl.rate
from public.statement_lines sl
where sl.match_status in ('matched', 'floating', 'no_product');
