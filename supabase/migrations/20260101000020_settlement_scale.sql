-- One query tells the settlement calculation which of a doctor's lines already belong to another settlement,
-- instead of thousands of small look-ups. Service role only (the app calls it after its own permission checks).
create index if not exists settlement_lines_line_idx on public.settlement_lines (line_id);
create or replace function public.lines_in_other_settlements(p_org uuid, p_pharmacies uuid[], p_start date, p_end date, p_exclude uuid default null)
returns table (line_id uuid) language sql stable security definer set search_path = public as $$
  select sl.line_id from public.settlement_lines sl
  join public.statement_lines l on l.id = sl.line_id
  where l.org_id = p_org and l.pharmacy_id = any (p_pharmacies) and l.txn_date between p_start and p_end
    and sl.settlement_id is distinct from p_exclude
$$;
revoke all on function public.lines_in_other_settlements(uuid, uuid[], date, date, uuid) from public, anon, authenticated;
grant execute on function public.lines_in_other_settlements(uuid, uuid[], date, date, uuid) to service_role;
