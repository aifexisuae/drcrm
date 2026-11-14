-- Stock-and-sale statements can count the distributor's own printed sale value (basis 'statement') instead of sale qty × PTR / NRV.
alter table public.statement_files drop constraint if exists statement_files_value_basis_check;
alter table public.statement_files add constraint statement_files_value_basis_check check (value_basis in ('ptr','nrv','statement'));
