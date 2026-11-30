-- Reminders and escalation for statements that have not arrived (monitoring step 2). Run migration 33 first.
-- Reminders go to people inside the organisation (in-app, and email according to each person's notification settings).
-- Nothing is sent outside the organisation.

alter table public.distributor_reporting
  add column owner_user_id uuid references auth.users(id) on delete set null,     -- responsible person
  add column manager_user_id uuid references auth.users(id) on delete set null;   -- escalation manager

create table public.reminder_rules (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  days_from_due int not null check (days_from_due between -30 and 60),            -- negative = before the due date
  audience text not null check (audience in ('owner','manager','management')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, days_from_due, audience)
);

-- One row per reminder actually sent. This is what stops repeats and what the screen shows as the communication log.
create table public.reminder_log (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  expected_id uuid not null references public.expected_statements(id) on delete cascade,
  rule_id uuid references public.reminder_rules(id) on delete set null,
  audience text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  sent_at timestamptz not null default now(),
  unique (expected_id, rule_id, user_id)
);
create index reminder_log_org_time on public.reminder_log (org_id, sent_at desc);

alter table public.reminder_rules enable row level security;
alter table public.reminder_log enable row level security;
revoke all on public.reminder_rules, public.reminder_log from anon, authenticated;
grant select on public.reminder_rules, public.reminder_log to authenticated;
create policy reminder_rules_select on public.reminder_rules for select to authenticated using (public.has_permission(org_id, 'statements.view'));
create policy reminder_log_select on public.reminder_log for select to authenticated using (public.has_permission(org_id, 'statements.view'));
create trigger reminder_rules_zz_audit after insert or update or delete on public.reminder_rules for each row execute function public.audit_row_change();

create or replace function public.seed_reminder_rules(p_org uuid) returns void language sql security definer set search_path = public as $$
  insert into public.reminder_rules (org_id, days_from_due, audience) values
    (p_org, -3, 'owner'), (p_org, 0, 'owner'), (p_org, 3, 'owner'), (p_org, 7, 'manager'), (p_org, 15, 'management')
  on conflict do nothing;
$$;
revoke execute on function public.seed_reminder_rules(uuid) from public, anon, authenticated;
-- Organisations that already have calendars get the standard rules.
select public.seed_reminder_rules(org_id) from (select distinct org_id from public.distributor_reporting) x;

-- The calendar now also names the responsible person and the escalation manager.
drop function if exists public.save_reporting_calendar(uuid, uuid, text, int, int, date, boolean);
create or replace function public.save_reporting_calendar(
  p_org uuid, p_dist uuid, p_frequency text, p_due_days int, p_grace_days int, p_start date, p_active boolean,
  p_owner uuid default null, p_manager uuid default null
) returns int language plpgsql security definer set search_path = public as $$
begin
  if not public.has_permission(p_org, 'distributors.manage') then raise exception 'You do not have permission to change reporting calendars.' using errcode = '42501'; end if;
  if p_start is null or p_start < current_date - 1095 then raise exception 'The first period cannot be more than three years back.'; end if;
  if p_start > current_date + 31 then raise exception 'The first period cannot be more than a month ahead.'; end if;
  if not exists (select 1 from public.distributors where id = p_dist and org_id = p_org) then raise exception 'Distributor not found.' using errcode = 'P0002'; end if;
  if p_owner is not null and not exists (select 1 from public.memberships where org_id = p_org and user_id = p_owner and status = 'active') then raise exception 'The responsible person must be an active team member.'; end if;
  if p_manager is not null and not exists (select 1 from public.memberships where org_id = p_org and user_id = p_manager and status = 'active') then raise exception 'The escalation manager must be an active team member.'; end if;
  if not exists (select 1 from public.distributor_reporting where org_id = p_org) then perform public.seed_reminder_rules(p_org); end if;
  insert into public.distributor_reporting (org_id, distributor_id, frequency, due_days, grace_days, start_from, active, owner_user_id, manager_user_id)
  values (p_org, p_dist, p_frequency, p_due_days, p_grace_days, p_start, coalesce(p_active, true), p_owner, p_manager)
  on conflict (org_id, distributor_id) do update
     set frequency = excluded.frequency, due_days = excluded.due_days, grace_days = excluded.grace_days, start_from = excluded.start_from, active = excluded.active,
         owner_user_id = excluded.owner_user_id, manager_user_id = excluded.manager_user_id, updated_at = now();
  delete from public.expected_statements where org_id = p_org and distributor_id = p_dist and not exempt;
  return public.generate_expected_for(p_org, p_dist);
end $$;
revoke execute on function public.save_reporting_calendar(uuid, uuid, text, int, int, date, boolean, uuid, uuid) from public, anon;
grant execute on function public.save_reporting_calendar(uuid, uuid, text, int, int, date, boolean, uuid, uuid) to authenticated;

create or replace function public.save_reminder_rule(p_org uuid, p_id uuid, p_days int, p_audience text, p_active boolean) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  if not public.has_permission(p_org, 'distributors.manage') then raise exception 'You do not have permission to change reminder rules.' using errcode = '42501'; end if;
  if p_days is null or p_days < -30 or p_days > 60 then raise exception 'Days must be between -30 and 60.'; end if;
  if p_audience not in ('owner','manager','management') then raise exception 'Choose who is reminded.'; end if;
  if p_id is null then
    insert into public.reminder_rules (org_id, days_from_due, audience, active) values (p_org, p_days, p_audience, coalesce(p_active, true))
    on conflict (org_id, days_from_due, audience) do update set active = excluded.active returning id into v;
  else
    update public.reminder_rules set days_from_due = p_days, audience = p_audience, active = coalesce(p_active, true) where id = p_id and org_id = p_org returning id into v;
    if v is null then raise exception 'Rule not found.' using errcode = 'P0002'; end if;
  end if;
  return v;
end $$;

create or replace function public.delete_reminder_rule(p_org uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.has_permission(p_org, 'distributors.manage') then raise exception 'You do not have permission to change reminder rules.' using errcode = '42501'; end if;
  delete from public.reminder_rules where id = p_id and org_id = p_org;
end $$;

-- Sends the reminders that are due, once each. A reminder is due when its trigger date (due date + the rule's days) has arrived,
-- the statement is still unresolved, and the trigger date is no more than 3 days ago (so a restart never floods people with old backlog).
-- A person who is not set up (no responsible person, no manager) is replaced by the next level up; management is everyone who can manage distributors.
create or replace function public.run_statement_reminders(p_org uuid default null) returns int
language plpgsql security definer set search_path = public as $$
declare r record; u uuid; rcpt uuid[]; n int := 0; rc int; v_title text; v_body text; v_when text; v_dist text; v_sev text;
begin
  for r in
    select e.id as expected_id, e.org_id, e.distributor_id, e.period_start, e.period_end, e.due_date, e.state,
           ru.id as rule_id, ru.days_from_due, ru.audience, dr.owner_user_id, dr.manager_user_id
      from public.expected_statement_status e
      join public.distributor_reporting dr on dr.org_id = e.org_id and dr.distributor_id = e.distributor_id and dr.active
      join public.reminder_rules ru on ru.org_id = e.org_id and ru.active
     where (p_org is null or e.org_id = p_org)
       and e.state in ('not_yet_due', 'awaiting', 'overdue')
       and current_date >= e.due_date + ru.days_from_due
       and current_date - (e.due_date + ru.days_from_due) <= 3
  loop
    rcpt := case
      when r.audience = 'owner' and r.owner_user_id is not null then array[r.owner_user_id]
      when r.audience in ('owner', 'manager') and r.manager_user_id is not null then array[r.manager_user_id]
      else array(select distinct m.user_id from public.memberships m join public.role_permissions rp on rp.role_id = m.role_id and rp.org_id = m.org_id
                  where m.org_id = r.org_id and m.status = 'active' and rp.permission_key = 'distributors.manage') end;
    select name into v_dist from public.distributors where id = r.distributor_id;
    v_when := case when r.days_from_due < 0 then 'is due in ' || (-r.days_from_due) || ' day' || case when r.days_from_due = -1 then '' else 's' end
                   when r.days_from_due = 0 then 'is due today'
                   else 'is ' || r.days_from_due || ' day' || case when r.days_from_due = 1 then '' else 's' end || ' overdue' end;
    v_title := 'Statement from ' || v_dist || ' ' || v_when;
    v_body := 'Period ' || to_char(r.period_start, 'DD Mon YYYY') || ' to ' || to_char(r.period_end, 'DD Mon YYYY') || '. Nothing has been received for it yet.';
    v_sev := case when r.audience = 'owner' and r.days_from_due <= 0 then 'info' when r.audience = 'management' then 'critical' else 'warning' end;
    foreach u in array rcpt loop
      insert into public.reminder_log (org_id, expected_id, rule_id, audience, user_id, title) values (r.org_id, r.expected_id, r.rule_id, r.audience, u, v_title)
      on conflict do nothing;
      get diagnostics rc = row_count;
      if rc = 1 then
        perform public.notify_user(r.org_id, u, 'statement.reminder', v_title, v_body, '/reporting', v_sev);
        n := n + 1;
      end if;
    end loop;
  end loop;
  return n;
end $$;
revoke execute on function public.run_statement_reminders(uuid) from public, anon, authenticated;
grant execute on function public.run_statement_reminders(uuid) to service_role;

-- "Send reminders now" for the people who manage distributors.
create or replace function public.send_statement_reminders_now(p_org uuid) returns int
language plpgsql security definer set search_path = public as $$
begin
  if not public.has_permission(p_org, 'distributors.manage') then raise exception 'You do not have permission to send reminders.' using errcode = '42501'; end if;
  perform public.generate_expected_for(p_org);
  return public.run_statement_reminders(p_org);
end $$;

revoke execute on function public.save_reminder_rule(uuid, uuid, int, text, boolean) from public, anon;
revoke execute on function public.delete_reminder_rule(uuid, uuid) from public, anon;
revoke execute on function public.send_statement_reminders_now(uuid) from public, anon;
grant execute on function public.save_reminder_rule(uuid, uuid, int, text, boolean) to authenticated;
grant execute on function public.delete_reminder_rule(uuid, uuid) to authenticated;
grant execute on function public.send_statement_reminders_now(uuid) to authenticated;
