-- Reports and dashboard: the database adds the figures up instead of the app reading every row. All run as the caller, so row level security
-- decides what is counted (an ASM or MR still sees only their doctors).

-- Settlements in a period, one row per doctor and status.
create or replace function public.report_settlement_groups(p_org uuid, p_from date, p_to date)
returns table(doctor_id uuid, code text, name text, status text, n bigint, eligible numeric, entitlement numeric, advances numeric, other numeric, payable numeric)
language sql stable security invoker set search_path = public as $$
  select s.doctor_id, coalesce(d.code, ''), coalesce(d.name, ''), s.status, count(*),
         coalesce(sum(s.eligible_business), 0), coalesce(sum(s.entitlement), 0), coalesce(sum(s.advances_applied), 0),
         coalesce(sum(s.other_deductions), 0), coalesce(sum(s.payable), 0)
  from settlements s left join doctors d on d.id = s.doctor_id
  where s.org_id = p_org and s.status <> 'void' and s.period_start >= p_from and s.period_end <= p_to
  group by s.doctor_id, d.code, d.name, s.status
$$;

-- Advances per doctor over all time: approved ones, what has been deducted from them, and those still awaiting approval.
create or replace function public.report_advance_balances(p_org uuid)
returns table(doctor_id uuid, code text, name text, advanced numeric, deducted numeric, pending numeric)
language sql stable security invoker set search_path = public as $$
  select a.doctor_id, coalesce(d.code, ''), coalesce(d.name, ''),
         coalesce(sum(a.amount) filter (where a.status = 'approved'), 0),
         coalesce(sum((select sum(x.amount) from advance_applications x where x.advance_id = a.id)) filter (where a.status = 'approved'), 0),
         coalesce(sum(a.amount) filter (where a.status <> 'approved'), 0)
  from advances a left join doctors d on d.id = a.doctor_id
  where a.org_id = p_org
  group by a.doctor_id, d.code, d.name
$$;

-- Distributor business by month.
create or replace function public.report_distributor_months(p_org uuid, p_from date, p_to date)
returns table(distributor_id uuid, name text, month text, lines bigint, invoiced numeric, returns numeric, net numeric, unmatched numeric, floating numeric)
language sql stable security invoker set search_path = public as $$
  select l.distributor_id, coalesce(d.name, ''), to_char(l.txn_date, 'YYYY-MM'), count(*),
         coalesce(sum(case when l.doc_type = 'invoice' then l.value else 0 end), 0),
         coalesce(sum(case when l.doc_type <> 'invoice' then -l.value else 0 end), 0),
         coalesce(sum(l.value), 0),
         coalesce(sum(case when l.match_status is distinct from 'floating' and l.match_status is distinct from 'matched' then l.value else 0 end), 0),
         coalesce(sum(case when l.match_status = 'floating' then l.value else 0 end), 0)
  from statement_lines l left join distributors d on d.id = l.distributor_id
  where l.org_id = p_org and l.txn_date >= p_from and l.txn_date <= p_to
  group by l.distributor_id, d.name, to_char(l.txn_date, 'YYYY-MM')
$$;

-- Chemists with at least one approved doctor link.
create or replace function public.report_mapped_pharmacies(p_org uuid)
returns bigint language sql stable security invoker set search_path = public as $$
  select count(distinct pharmacy_id) from doctor_pharmacy_map where org_id = p_org and status = 'approved'
$$;

grant execute on function public.report_settlement_groups(uuid, date, date) to authenticated;
grant execute on function public.report_advance_balances(uuid) to authenticated;
grant execute on function public.report_distributor_months(uuid, date, date) to authenticated;
grant execute on function public.report_mapped_pharmacies(uuid) to authenticated;
