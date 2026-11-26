-- Floating sales: statement lines whose chemist is not in the master (or not linked to any doctor).
-- They are kept apart from matching exceptions, never counted for a doctor, and can be re-checked once the chemist is added.
alter table public.statement_lines drop constraint if exists statement_lines_match_status_check;
alter table public.statement_lines add constraint statement_lines_match_status_check
  check (match_status in ('pending','matched','exception','excluded','floating'));
create index if not exists statement_lines_floating_idx on public.statement_lines (org_id, distributor_id, pharmacy_name_raw) where match_status = 'floating';
