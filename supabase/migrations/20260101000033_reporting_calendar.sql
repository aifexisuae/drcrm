-- Reporting calendar and expected statements (monitoring step 1).
-- Each distributor can have a reporting schedule. The system works out which statements are expected, and whether each one has arrived,
-- is awaited, or is overdue. The state is computed from the statement files themselves, so it cannot drift: delete a file and the period is awaited again.

create table public.distributor_reporting (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  distributor_id uuid not null,
  frequency text not null default 'monthly' check (frequency in ('weekly','fortnightly','monthly')),
  due_days int not null default 7 check (due_days between 0 and 90),     -- days after the period ends that the statement is due
  grace_days int not null default 3 check (grace_days between 0 and 60), -- extra days before it counts as overdue
  start_from date not null,                                              -- first period to expect (monthly: the month containing it)
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, distributor_id),
  foreign key (org_id, distributor_id) references public.distributors(org_id, id) on delete cascade
);

create table public.expected_statements (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  distributor_id uuid not null,
  period_start date not null,
  period_end date not null,
  exempt boolean not null default false,
  exempt_reason text,
  exempt_by uuid,
  created_at timestamptz not null default now(),
  unique (org_id, distributor_id, period_start),
  check (period_end >= period_start),
  foreign key (org_id, distributor_id) references public.distributors(org_id, id) on delete cascade
);
create index expected_statements_org_period on public.expected_statements (org_id, period_start desc);

alter table public.distributor_reporting enable row level security;
alter table public.expected_statements enable row level security;
revoke all on public.distributor_reporting, public.expected_statements from anon, authenticated;
grant select on public.distributor_reporting, public.expected_statements to authenticated;
create policy distributor_reporting_select on public.distributor_reporting for select to authenticated using (public.has_permission(org_id, 'statements.view'));
create policy expected_statements_select on public.expected_statements for select to authenticated using (public.has_permission(org_id, 'statements.view'));
create trigger distributor_reporting_zz_audit after insert or update or delete on public.distributor_reporting for each row execute function public.audit_row_change();

-- A statement covers an expected period when its dates cover it, allowing 2 days at either edge.
create view public.expected_statement_status with (security_invoker = true) as
select e.id, e.org_id, e.distributor_id, e.period_start, e.period_end,
       (e.period_end + r.due_days) as due_date,
       (e.period_end + r.due_days + r.grace_days) as overdue_after,
       e.exempt, e.exempt_reason, f.id as file_id, f.status as file_status, f.filename,
       case
         when e.exempt then 'exempted'
         when f.id is not null then case f.status when 'failed' then 'failed' when 'processing' then 'processing' else 'received' end
         when current_date <= e.period_end then 'not_yet_due'
         when current_date <= e.period_end + r.due_days + r.grace_days then 'awaiting'
         else 'overdue' end as state,
       case when f.id is null and not e.exempt then greatest(0, current_date - (e.period_end + r.due_days + r.grace_days)) else 0 end as days_overdue
  from public.expected_statements e
  join public.distributor_reporting r on r.org_id = e.org_id and r.distributor_id = e.distributor_id
  left join lateral (
    select sf.id, sf.status, sf.filename from public.statement_files sf
     where sf.org_id = e.org_id and sf.distributor_id = e.distributor_id
       and sf.period_start <= e.period_start + 2 and sf.period_end >= e.period_end - 2
     order by (sf.status in ('extracted','needs_review')) desc, sf.created_at desc limit 1
  ) f on true;
grant select on public.expected_statement_status to authenticated;

-- Creates every expected period that has started and does not exist yet. Idempotent.
create or replace function public.generate_expected_for(p_org uuid, p_dist uuid default null) returns int
language plpgsql security definer set search_path = public as $$
declare r record; s date; e date; n int := 0; k int; rc int;
begin
  for r in select * from public.distributor_reporting where org_id = p_org and active and (p_dist is null or distributor_id = p_dist) loop
    s := case when r.frequency = 'monthly' then date_trunc('month', r.start_from)::date else r.start_from end;
    k := 0;
    while s <= current_date and k < 400 loop
      e := case r.frequency when 'monthly' then (s + interval '1 month')::date - 1 when 'weekly' then s + 6 else s + 13 end;
      insert into public.expected_statements (org_id, distributor_id, period_start, period_end) values (p_org, r.distributor_id, s, e) on conflict do nothing;
      get diagnostics rc = row_count; n := n + rc;
      s := e + 1; k := k + 1;
    end loop;
  end loop;
  return n;
end $$;
revoke execute on function public.generate_expected_for(uuid, uuid) from public, anon, authenticated;

create or replace function public.save_reporting_calendar(
  p_org uuid, p_dist uuid, p_frequency text, p_due_days int, p_grace_days int, p_start date, p_active boolean
) returns int language plpgsql security definer set search_path = public as $$
begin
  if not public.has_permission(p_org, 'distributors.manage') then raise exception 'You do not have permission to change reporting calendars.' using errcode = '42501'; end if;
  if p_start is null or p_start < current_date - 1095 then raise exception 'The first period cannot be more than three years back.'; end if;
  if p_start > current_date + 31 then raise exception 'The first period cannot be more than a month ahead.'; end if;
  if not exists (select 1 from public.distributors where id = p_dist and org_id = p_org) then raise exception 'Distributor not found.' using errcode = 'P0002'; end if;
  insert into public.distributor_reporting (org_id, distributor_id, frequency, due_days, grace_days, start_from, active)
  values (p_org, p_dist, p_frequency, p_due_days, p_grace_days, p_start, coalesce(p_active, true))
  on conflict (org_id, distributor_id) do update
     set frequency = excluded.frequency, due_days = excluded.due_days, grace_days = excluded.grace_days, start_from = excluded.start_from, active = excluded.active, updated_at = now();
  -- The expected periods follow the calendar. Periods a person exempted are kept; everything else is rebuilt (arrivals are read from the files, so nothing is lost).
  delete from public.expected_statements where org_id = p_org and distributor_id = p_dist and not exempt;
  return public.generate_expected_for(p_org, p_dist);
end $$;

create or replace function public.refresh_expected_statements(p_org uuid) returns int
language plpgsql security definer set search_path = public as $$
begin
  if not public.has_permission(p_org, 'statements.view') then raise exception 'not allowed' using errcode = '42501'; end if;
  return public.generate_expected_for(p_org);
end $$;

create or replace function public.set_statement_exemption(p_expected uuid, p_exempt boolean, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare e public.expected_statements%rowtype;
begin
  select * into e from public.expected_statements where id = p_expected;
  if not found then raise exception 'Expected statement not found.' using errcode = 'P0002'; end if;
  if not public.has_permission(e.org_id, 'distributors.manage') then raise exception 'You do not have permission to exempt statements.' using errcode = '42501'; end if;
  if p_exempt and coalesce(btrim(p_reason), '') = '' then raise exception 'Please give a reason.'; end if;
  update public.expected_statements set exempt = p_exempt, exempt_reason = case when p_exempt then btrim(p_reason) else null end, exempt_by = case when p_exempt then auth.uid() else null end where id = p_expected;
  perform public.audit_write(e.org_id, case when p_exempt then 'reporting.exempt' else 'reporting.unexempt' end, 'expected_statements', p_expected::text,
    jsonb_build_object('distributor_id', e.distributor_id, 'period_start', e.period_start, 'period_end', e.period_end, 'reason', p_reason));
end $$;

-- Daily job (service role): every organisation.
create or replace function public.generate_expected_all() returns int
language plpgsql security definer set search_path = public as $$
declare o record; n int := 0;
begin
  for o in select distinct org_id from public.distributor_reporting where active loop n := n + public.generate_expected_for(o.org_id); end loop;
  return n;
end $$;
revoke execute on function public.generate_expected_all() from public, anon, authenticated;
grant execute on function public.generate_expected_all() to service_role;

revoke execute on function public.save_reporting_calendar(uuid, uuid, text, int, int, date, boolean) from public, anon;
revoke execute on function public.refresh_expected_statements(uuid) from public, anon;
revoke execute on function public.set_statement_exemption(uuid, boolean, text) from public, anon;
grant execute on function public.save_reporting_calendar(uuid, uuid, text, int, int, date, boolean) to authenticated;
grant execute on function public.refresh_expected_statements(uuid) to authenticated;
grant execute on function public.set_statement_exemption(uuid, boolean, text) to authenticated;
