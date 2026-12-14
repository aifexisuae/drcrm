-- Settlement cycle per doctor: monthly (default, as today) or quarterly. Additive: one new column with a default, nothing else changes.
alter table public.doctors add column if not exists settlement_cycle text not null default 'monthly';
do $$ begin
  alter table public.doctors add constraint doctors_settlement_cycle_chk check (settlement_cycle in ('monthly','quarterly'));
exception when duplicate_object then null; end $$;
