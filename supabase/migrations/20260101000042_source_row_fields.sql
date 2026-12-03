-- Real columns for the product details a distributor prints on each statement row: batch, expiry, rate, scheme %, free quantity, tax.
-- Until now these were kept only as loose text inside statement_source_rows.detail ("col:Batch No" and so on). Additive: that text stays.
-- The values are read from the row's own columns when the statement is saved; nothing is recalculated and no settlement uses them yet.
-- The holding table gets the same columns, because publishing copies every column by name. Run migrations 1 to 41 first.

alter table public.statement_source_rows
  add column if not exists batch_no    text,
  add column if not exists expiry_date date,
  add column if not exists rate        numeric(18,4),
  add column if not exists scheme_pct  numeric(7,2),
  add column if not exists free_qty    numeric(18,3),
  add column if not exists tax_amount  numeric(18,2);

alter table public.statement_source_rows_stage
  add column if not exists batch_no    text,
  add column if not exists expiry_date date,
  add column if not exists rate        numeric(18,4),
  add column if not exists scheme_pct  numeric(7,2),
  add column if not exists free_qty    numeric(18,3),
  add column if not exists tax_amount  numeric(18,2);

-- For "what is about to expire" questions later.
create index if not exists statement_source_rows_expiry on public.statement_source_rows (org_id, expiry_date) where expiry_date is not null;
