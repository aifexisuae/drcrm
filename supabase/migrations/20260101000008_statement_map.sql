-- Remembers, per distributor, which statement column holds what, so the second upload needs no setup.
alter table public.distributors add column if not exists statement_map jsonb;
