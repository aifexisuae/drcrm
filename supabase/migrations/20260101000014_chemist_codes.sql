-- Distributor chemist codes, pharmacy city, doctor MR name.
alter table public.pharmacy_distributors add column if not exists distributor_code text;
alter table public.pharmacies add column if not exists city text;
alter table public.doctors add column if not exists mr_name text;
alter table public.statement_lines drop constraint if exists statement_lines_match_method_check;
alter table public.statement_lines add constraint statement_lines_match_method_check
  check (match_method in ('tax_id','alias','fuzzy','manual','code'));
create unique index if not exists pharmacy_distributors_code_uq
  on public.pharmacy_distributors (org_id, distributor_id, lower(btrim(distributor_code)))
  where distributor_code is not null and btrim(distributor_code) <> '';
