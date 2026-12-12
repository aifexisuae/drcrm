-- Approval inbox and approval emails.
-- Additive. Adds: organisation email settings, a per-person switch, a reminder log, "someone needs to approve" notifications for the
-- approvals that had none (commitments, advances, mappings, rule versions, adjustments), and richer settlement notifications that open the inbox.

-- ---------- settings ----------
create table public.approval_email_settings (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  enabled boolean not null default true,
  style text not null default 'each' check (style in ('each','digest')),
  reminder_frequency text not null default 'off' check (reminder_frequency in ('off','daily','every_2_days','weekly')),
  skip_weekends boolean not null default false,
  stop_after_days int not null default 7 check (stop_after_days between 1 and 60),
  escalate_after_days int check (escalate_after_days is null or escalate_after_days between 1 and 60),
  timezone text not null default 'Asia/Kolkata',
  updated_at timestamptz not null default now()
);
alter table public.approval_email_settings enable row level security;
grant select, insert, update on public.approval_email_settings to authenticated;
create policy aes_select on public.approval_email_settings for select to authenticated using (public.is_member(org_id));
create policy aes_insert on public.approval_email_settings for insert to authenticated with check (public.has_permission(org_id, 'workflow.manage'));
create policy aes_update on public.approval_email_settings for update to authenticated
  using (public.has_permission(org_id, 'workflow.manage')) with check (public.has_permission(org_id, 'workflow.manage'));
create trigger aes_org_fixed before update on public.approval_email_settings for each row execute function public.forbid_org_change();

create table public.approval_email_user (
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  email_enabled boolean not null default true,
  reminders_enabled boolean not null default true,
  primary key (org_id, user_id)
);
alter table public.approval_email_user enable row level security;
grant select, insert, update on public.approval_email_user to authenticated;
create policy aeu_select on public.approval_email_user for select to authenticated using (user_id = (select auth.uid()));
create policy aeu_insert on public.approval_email_user for insert to authenticated with check (user_id = (select auth.uid()) and public.is_member(org_id));
create policy aeu_update on public.approval_email_user for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- What the daily reminder job has already sent, so nothing goes out twice. Written only by the server (service role).
create table public.approval_email_log (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('reminder','escalation')),
  entity_key text not null default '',
  sent_at timestamptz not null default now()
);
create index approval_email_log_idx on public.approval_email_log (org_id, user_id, kind, sent_at desc);
alter table public.approval_email_log enable row level security;

-- ---------- notify_user: approval emails follow the organisation and personal switches ----------
create or replace function public.is_approval_event(p_type text) returns boolean language sql immutable as $$
  select p_type in ('settlement.pending_verification','settlement.verified','settlement.approved','approval.requested')
$$;

create or replace function public.notify_user(
  p_org uuid, p_user uuid, p_type text, p_title text, p_body text default '', p_link text default null, p_severity text default 'info')
returns uuid language plpgsql security definer set search_path = public as $$
declare v_pref public.notification_preferences%rowtype; v_id uuid; v_email boolean; v_set public.approval_email_settings%rowtype; v_me public.approval_email_user%rowtype;
begin
  if not exists (select 1 from public.memberships where org_id = p_org and user_id = p_user and status = 'active') then
    return null;
  end if;
  select * into v_pref from public.notification_preferences where user_id = p_user and org_id = p_org and event_type = p_type;
  if found and not v_pref.in_app and not v_pref.email then return null; end if;
  if public.is_approval_event(p_type) then
    -- Approval emails: on unless the organisation or this person switched them off; "summary" style sends none per item (the daily summary covers them).
    select * into v_set from public.approval_email_settings where org_id = p_org;
    select * into v_me from public.approval_email_user where org_id = p_org and user_id = p_user;
    v_email := coalesce(v_set.enabled, true) and coalesce(v_set.style, 'each') = 'each' and coalesce(v_me.email_enabled, true);
  else
    v_email := case when found then v_pref.email else p_severity in ('warning','critical') end;
  end if;
  insert into public.notifications (org_id, user_id, type, title, body, link, severity)
  values (p_org, p_user, p_type, p_title, p_body, p_link, p_severity) returning id into v_id;
  if v_email then
    insert into public.notification_outbox (org_id, user_id, notification_id) values (p_org, p_user, v_id);
  end if;
  return v_id;
end $$;
revoke execute on function public.notify_user(uuid, uuid, text, text, text, text, text) from public, anon, authenticated;

-- Tells everyone who may approve (except the person who made the request). A second request of the same kind within an hour is not announced
-- again to a person who still has the first unread, so a bulk proposal does not flood anyone; the Approval inbox lists every item anyway.
create or replace function public.notify_approvers(
  p_org uuid, p_perm text, p_exclude uuid, p_title text, p_body text, p_link text default '/inbox', p_type text default 'approval.requested')
returns int language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select distinct m.user_id from public.memberships m
           join public.role_permissions rp on rp.role_id = m.role_id and rp.org_id = m.org_id
           where m.org_id = p_org and m.status = 'active' and rp.permission_key = p_perm
             and m.user_id is distinct from p_exclude loop
    if exists (select 1 from public.notifications x where x.user_id = r.user_id and x.org_id = p_org and x.type = p_type
               and x.title = p_title and x.read_at is null and x.created_at > now() - interval '1 hour') then continue; end if;
    perform public.notify_user(p_org, r.user_id, p_type, p_title, p_body, p_link, 'info');
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function public.notify_approvers(uuid, text, uuid, text, text, text, text) from public, anon, authenticated;

create or replace function public.approval_requested() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_doc text; v_maker uuid;
begin
  if tg_table_name = 'commitments' and new.status = 'pending' then
    select name into v_doc from public.doctors where id = new.doctor_id;
    perform public.notify_approvers(new.org_id, 'commitments.approve', new.created_by, 'Doctor commitment needs approval', coalesce(v_doc,'A doctor') || ' · ' || new.percentage || '%');
  elsif tg_table_name = 'advances' and new.status = 'pending' then
    select name into v_doc from public.doctors where id = new.doctor_id;
    perform public.notify_approvers(new.org_id, 'advances.approve', new.entered_by, 'Doctor advance needs approval', coalesce(v_doc,'A doctor') || ' · ' || new.amount);
  elsif tg_table_name = 'doctor_pharmacy_map' and new.status = 'proposed' then
    perform public.notify_approvers(new.org_id, 'mappings.approve', new.proposed_by, 'Chemist mapping needs approval', 'A chemist was proposed for a doctor');
  elsif tg_table_name = 'rule_versions' and new.status = 'pending' then
    perform public.notify_approvers(new.org_id, 'rules.approve', new.created_by, 'Business rule version needs approval', 'Version ' || new.version);
  elsif tg_table_name = 'manual_adjustments' and new.status = 'pending' then
    perform public.notify_approvers(new.org_id, 'settlements.approve', new.proposed_by, 'Settlement adjustment needs approval', new.amount || ' · ' || new.reason);
  end if;
  return new;
end $$;
create trigger commitments_zz_requested after insert on public.commitments for each row execute function public.approval_requested();
create trigger advances_zz_requested after insert on public.advances for each row execute function public.approval_requested();
create trigger mappings_zz_requested after insert on public.doctor_pharmacy_map for each row execute function public.approval_requested();
create trigger rules_zz_requested after insert on public.rule_versions for each row execute function public.approval_requested();
create trigger adjustments_zz_requested after insert on public.manual_adjustments for each row execute function public.approval_requested();

-- ---------- settlement notifications: say what it is, and open the Approval inbox ----------
create or replace function public.settlement_notify() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_doc public.doctors%rowtype; v_link text := '/inbox'; v_body text; v_applies boolean;
begin
  if new.status is not distinct from old.status then return new; end if;
  select * into v_doc from public.doctors where id = new.doctor_id;
  v_body := v_doc.name || ' (' || v_doc.code || ') · ' || to_char(new.period_start, 'DD Mon YYYY') || ' to ' || to_char(new.period_end, 'DD Mon YYYY')
         || ' · payable ' || new.currency || ' ' || to_char(new.payable, 'FM999,999,999,990.00');
  if new.status = 'pending_verification' then
    if v_doc.mr_user_id is not null then perform public.notify_user(new.org_id, v_doc.mr_user_id, 'settlement.pending_verification', 'Please confirm the business for ' || v_doc.name, v_body, v_link, 'warning'); end if;
    if v_doc.asm_user_id is not null and v_doc.asm_user_id is distinct from v_doc.mr_user_id then perform public.notify_user(new.org_id, v_doc.asm_user_id, 'settlement.pending_verification', 'Please confirm the business for ' || v_doc.name, v_body, v_link, 'warning'); end if;
  elsif new.status = 'verified' then
    -- when the organisation does not require approval the settlement is approved at once and nobody needs telling
    begin v_applies := public.workflow_applies(new.org_id, 'settlement', new.id); exception when others then v_applies := true; end;
    if v_applies is not false then
    perform public.notify_approvers(new.org_id, 'settlements.approve', new.created_by, 'Settlement ready for approval', v_body, v_link, 'settlement.verified');
    end if;
  elsif new.status = 'approved' then
    perform public.notify_approvers(new.org_id, 'settlements.authorise_payment', coalesce(new.approved_by, new.created_by), 'Settlement awaiting payment authorisation', v_body, v_link, 'settlement.approved');
  elsif new.status = 'on_hold' then
    perform public.notify_permission(new.org_id, 'compliance.approve', 'settlement.on_hold', 'Settlement on hold', coalesce(new.hold_reason,''), '/settlements/' || new.id, 'critical');
  elsif new.status = 'paid' and new.created_by is not null then
    perform public.notify_user(new.org_id, new.created_by, 'settlement.paid', 'Settlement paid', v_doc.name, '/settlements/' || new.id, 'success');
  elsif new.status = 'draft' and old.status = 'pending_verification' and new.created_by is not null then
    perform public.notify_user(new.org_id, new.created_by, 'settlement.returned', 'Settlement returned for correction', v_doc.name, '/settlements/' || new.id, 'warning');
  end if;
  return new;
end $$;
