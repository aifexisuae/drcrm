-- Configurable maker-checker. Each organisation chooses, per workflow step: whether the check applies, how many people must approve,
-- which role may approve, whether the maker may approve their own work, and the amount above which the check applies.
-- Defaults reproduce the previous fixed behaviour exactly, so existing organisations see no change until an Org Admin edits them.
-- Locked for everyone: payment authorisation by a third person, and every change here is written to the audit log.

insert into public.permissions (key, module, label, description, sort) values
 ('workflow.view','Workflow','View approval workflow','See the approval rules configured for this organisation',44),
 ('workflow.manage','Workflow','Manage approval workflow','Change who must approve each step, and the thresholds',45)
on conflict (key) do nothing;
insert into public.role_permissions (role_id, org_id, permission_key)
select r.id, r.org_id, p.key from public.roles r cross join (values ('workflow.view'),('workflow.manage')) p(key)
where r.name = 'Org Admin' and r.is_system
on conflict do nothing;
insert into public.role_permissions (role_id, org_id, permission_key)
select r.id, r.org_id, 'workflow.view' from public.roles r where r.name in ('Finance Manager','Compliance Officer') and r.is_system
on conflict do nothing;

create table public.org_workflow_settings (
  org_id uuid not null references public.organizations(id) on delete cascade,
  step text not null check (step in ('commitment','mapping','advance','rule','pack','adjustment','mr','asm','settlement','payment')),
  enabled boolean not null default true,
  approvals_required int not null default 1 check (approvals_required between 1 and 3),
  approver_role_id uuid,
  allow_self_approval boolean not null default false,
  threshold_amount numeric(18,2) not null default 0 check (threshold_amount >= 0),
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (org_id, step),
  foreign key (org_id, approver_role_id) references public.roles(org_id, id),
  check (step in ('advance','adjustment','mr','asm','settlement') or threshold_amount = 0),
  check (step not in ('mr','asm','payment') or approvals_required = 1),
  check (step <> 'payment' or (enabled and not allow_self_approval and threshold_amount = 0))
);
alter table public.org_workflow_settings enable row level security;
grant select, insert, update, delete on public.org_workflow_settings to authenticated;
create policy ows_select on public.org_workflow_settings for select to authenticated using (public.is_member(org_id));
create policy ows_insert on public.org_workflow_settings for insert to authenticated with check (public.has_permission(org_id, 'workflow.manage'));
create policy ows_update on public.org_workflow_settings for update to authenticated
  using (public.has_permission(org_id, 'workflow.manage')) with check (public.has_permission(org_id, 'workflow.manage'));
create policy ows_delete on public.org_workflow_settings for delete to authenticated using (public.has_permission(org_id, 'workflow.manage'));
create trigger ows_org_fixed before update on public.org_workflow_settings for each row execute function public.forbid_org_change();
create trigger ows_zz_audit after insert or update or delete on public.org_workflow_settings for each row execute function public.audit_row_change();

create or replace function public.workflow_settings_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_asm boolean; v_mr boolean;
begin
  new.updated_by := (select auth.uid()); new.updated_at := now();
  if new.step in ('mr','asm') then
    v_asm := case when new.step = 'asm' then new.enabled else coalesce((select enabled from public.org_workflow_settings where org_id = new.org_id and step = 'asm'), true) end;
    v_mr  := case when new.step = 'mr'  then new.enabled else coalesce((select enabled from public.org_workflow_settings where org_id = new.org_id and step = 'mr'), true) end;
    if not v_asm and not v_mr then
      raise exception 'At least one of MR verification and ASM verification must stay on' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
create trigger ows_a_guard before insert or update on public.org_workflow_settings for each row execute function public.workflow_settings_guard();

-- The effective rule for one step. Missing rows mean the original defaults. When the check does not apply (switched off, or the
-- amount is at or under the threshold) one person may complete the step, including the maker.
create or replace function public.workflow_rule(p_org uuid, p_step text, p_amount numeric default null)
returns table (applies boolean, approvals int, role_id uuid, role_name text, allow_self boolean, enabled boolean, threshold numeric)
language plpgsql stable security definer set search_path = public as $$
declare s public.org_workflow_settings%rowtype; v_on boolean; v_thr numeric; v_app boolean;
begin
  select * into s from public.org_workflow_settings where org_id = p_org and step = p_step;
  v_on := coalesce(s.enabled, true); v_thr := coalesce(s.threshold_amount, 0);
  v_app := v_on and (v_thr = 0 or p_amount is null or p_amount > v_thr);
  return query select v_app,
    case when v_app then coalesce(s.approvals_required, 1) else 1 end,
    case when v_app then s.approver_role_id else null end,
    (select r.name from public.roles r where r.id = s.approver_role_id and v_app),
    case when v_app then coalesce(s.allow_self_approval, p_step in ('mr','asm')) else true end,
    v_on, v_thr;
end $$;
grant execute on function public.workflow_rule(uuid, text, numeric) to authenticated;

create or replace function public.has_workflow_role(p_org uuid, p_user uuid, p_role uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.memberships m where m.org_id = p_org and m.user_id = p_user and m.status = 'active' and m.role_id = p_role)
$$;

create table public.workflow_approvals (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  step text not null,
  entity_id uuid not null,
  approver uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  unique (step, entity_id, approver)
);
alter table public.workflow_approvals enable row level security;
grant select on public.workflow_approvals to authenticated;
create policy wfa_select on public.workflow_approvals for select to authenticated using (public.is_member(org_id));

create or replace function public.workflow_entity(p_step text, p_entity uuid, out o_org uuid, out o_maker uuid, out o_amount numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  if p_step = 'commitment' then select org_id, created_by, null into o_org, o_maker, o_amount from public.commitments where id = p_entity;
  elsif p_step = 'mapping' then select org_id, proposed_by, null into o_org, o_maker, o_amount from public.doctor_pharmacy_map where id = p_entity;
  elsif p_step = 'advance' then select org_id, entered_by, amount into o_org, o_maker, o_amount from public.advances where id = p_entity;
  elsif p_step = 'rule' then select org_id, created_by, null into o_org, o_maker, o_amount from public.rule_versions where id = p_entity;
  elsif p_step = 'pack' then select org_id, created_by, null into o_org, o_maker, o_amount from public.country_rule_packs where id = p_entity;
  elsif p_step = 'adjustment' then select org_id, proposed_by, abs(amount) into o_org, o_maker, o_amount from public.manual_adjustments where id = p_entity;
  elsif p_step = 'settlement' then select org_id, created_by, payable into o_org, o_maker, o_amount from public.settlements where id = p_entity;
  else raise exception 'Unknown workflow step %', p_step; end if;
end $$;

-- Called by the app before it changes a record to approved. Records this person's approval when more than one is needed.
create or replace function public.workflow_approve_step(p_org uuid, p_step text, p_entity uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := (select auth.uid()); e record; r record; v_have int := 1;
begin
  if v_uid is null or not public.is_member(p_org) then raise exception 'not a member' using errcode = '42501'; end if;
  select * into e from public.workflow_entity(p_step, p_entity);
  if e.o_org is distinct from p_org then raise exception 'Not found' using errcode = '42501'; end if;
  select * into r from public.workflow_rule(p_org, p_step, e.o_amount);
  if not r.applies then return jsonb_build_object('need', 1, 'have', 1, 'done', true); end if;
  if v_uid = e.o_maker and not r.allow_self then
    raise exception 'Maker-checker check constraint: the person who created this cannot approve it' using errcode = '23514';
  end if;
  if r.role_id is not null and not public.has_workflow_role(p_org, v_uid, r.role_id) then
    raise exception 'Only users with the % role can approve this step', r.role_name using errcode = '42501';
  end if;
  if r.approvals > 1 then
    insert into public.workflow_approvals (org_id, step, entity_id, approver) values (p_org, p_step, p_entity, v_uid) on conflict do nothing;
    select count(distinct approver) into v_have from public.workflow_approvals
     where step = p_step and entity_id = p_entity and (r.allow_self or approver is distinct from e.o_maker);
  end if;
  return jsonb_build_object('need', r.approvals, 'have', v_have, 'done', v_have >= r.approvals);
end $$;
grant execute on function public.workflow_approve_step(uuid, text, uuid) to authenticated;

create or replace function public.workflow_approve_many(p_org uuid, p_step text, p_ids uuid[]) returns uuid[]
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_done uuid[] := '{}'; r jsonb;
begin
  foreach v_id in array p_ids loop
    begin
      r := public.workflow_approve_step(p_org, p_step, v_id);
      if (r->>'done')::boolean then v_done := v_done || v_id; end if;
    exception when others then null;
    end;
  end loop;
  return v_done;
end $$;
grant execute on function public.workflow_approve_many(uuid, text, uuid[]) to authenticated;

-- Database-side enforcement, so the rule holds no matter which screen or script changes the status.
create or replace function public.workflow_gate() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := (select auth.uid()); e record; r record; v_have int;
begin
  if new.status = tg_argv[1] and old.status is distinct from new.status and v_uid is not null then
    select * into e from public.workflow_entity(tg_argv[0], new.id);
    select * into r from public.workflow_rule(new.org_id, tg_argv[0], e.o_amount);
    if r.applies then
      if v_uid = e.o_maker and not r.allow_self then
        raise exception 'Maker-checker check constraint: the person who created this cannot approve it' using errcode = '23514';
      end if;
      if r.role_id is not null and not public.has_workflow_role(new.org_id, v_uid, r.role_id) then
        raise exception 'Only users with the % role can approve this step', r.role_name using errcode = '42501';
      end if;
      if r.approvals > 1 then
        select count(distinct approver) into v_have from public.workflow_approvals
         where step = tg_argv[0] and entity_id = new.id and (r.allow_self or approver is distinct from e.o_maker);
        if v_have < r.approvals then
          raise exception 'This needs % approvals; % recorded', r.approvals, v_have using errcode = '42501';
        end if;
      end if;
    end if;
  end if;
  return new;
end $$;

do $$
declare t text; c record;
begin
  foreach t in array array['commitments','advances','doctor_pharmacy_map','country_rule_packs','rule_versions','manual_adjustments','settlements'] loop
    for c in select con.conname from pg_constraint con where con.conrelid = ('public.' || t)::regclass and con.contype = 'c'
              and pg_get_constraintdef(con.oid) ilike '%approved_by IS NULL) OR (approved_by IS DISTINCT FROM%' loop
      execute format('alter table public.%I drop constraint %I', t, c.conname);
    end loop;
  end loop;
end $$;

create trigger commitments_c_gate before update on public.commitments for each row execute function public.workflow_gate('commitment','approved');
create trigger advances_c_gate before update on public.advances for each row execute function public.workflow_gate('advance','approved');
create trigger map_c_gate before update on public.doctor_pharmacy_map for each row execute function public.workflow_gate('mapping','approved');
create trigger packs_c_gate before update on public.country_rule_packs for each row execute function public.workflow_gate('pack','approved');
create trigger rules_c_gate before update on public.rule_versions for each row execute function public.workflow_gate('rule','active');
create trigger adjustments_c_gate before update on public.manual_adjustments for each row execute function public.workflow_gate('adjustment','approved');

-- Verification steps: the person who made the settlement may confirm only if the organisation allows it.
create or replace function public.settlement_approvals_gate() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_set public.settlements%rowtype; r record;
begin
  select * into v_set from public.settlements where id = new.settlement_id;
  select * into r from public.workflow_rule(new.org_id, new.step, v_set.payable);
  if r.applies then
    if new.user_id = v_set.created_by and not r.allow_self then
      raise exception 'Maker-checker check constraint: the person who created this settlement cannot confirm the % step', upper(new.step) using errcode = '23514';
    end if;
    if r.role_id is not null and not public.has_workflow_role(new.org_id, new.user_id, r.role_id) then
      raise exception 'Only users with the % role can confirm the % step', r.role_name, upper(new.step) using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
create trigger settlement_approvals_a_gate before insert on public.settlement_approvals for each row execute function public.settlement_approvals_gate();

create or replace function public.approval_progress() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_set public.settlements%rowtype; v_asm text; v_mr text; v_asm_req boolean; v_mr_req boolean;
begin
  select * into v_set from public.settlements where id = new.settlement_id for update;
  if v_set.status <> 'pending_verification' then
    raise exception 'Settlement is not awaiting verification' using errcode = '42501';
  end if;
  if new.decision <> 'approved' then
    perform set_config('app.system_transition', 'on', true);
    update public.settlements set status = 'draft' where id = v_set.id;
    perform set_config('app.system_transition', 'off', true);
    return null;
  end if;
  select applies into v_asm_req from public.workflow_rule(v_set.org_id, 'asm', v_set.payable);
  select applies into v_mr_req from public.workflow_rule(v_set.org_id, 'mr', v_set.payable);
  select decision into v_asm from public.settlement_approvals where settlement_id = v_set.id and step = 'asm' and decided_at >= v_set.submitted_at order by id desc limit 1;
  select decision into v_mr  from public.settlement_approvals where settlement_id = v_set.id and step = 'mr'  and decided_at >= v_set.submitted_at order by id desc limit 1;
  if (not v_asm_req or v_asm = 'approved') and (not v_mr_req or v_mr = 'approved') then
    perform set_config('app.system_transition', 'on', true);
    update public.settlements set status = 'verified' where id = v_set.id;
    perform set_config('app.system_transition', 'off', true);
  end if;
  return null;
end $$;

create or replace function public.settlement_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := (select auth.uid());
  v_sys boolean := coalesce(current_setting('app.system_transition', true), '') = 'on';
  v_country text; v_step text; v_dec text; v_figs boolean; v_pay boolean; v_rule record;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then raise exception 'Settlements start as draft'; end if;
    return new;
  end if;

  v_figs := new.eligible_business is distinct from old.eligible_business or new.percentage is distinct from old.percentage
    or new.entitlement is distinct from old.entitlement or new.advances_applied is distinct from old.advances_applied
    or new.other_deductions is distinct from old.other_deductions or new.payable is distinct from old.payable
    or new.rule_version_id is distinct from old.rule_version_id or new.commitment_id is distinct from old.commitment_id
    or new.doctor_id is distinct from old.doctor_id or new.period_start is distinct from old.period_start
    or new.period_end is distinct from old.period_end or new.currency is distinct from old.currency;
  v_pay := new.payment_reference is distinct from old.payment_reference or new.payment_mode is distinct from old.payment_mode
    or new.acknowledgement_path is distinct from old.acknowledgement_path;

  if old.status in ('verified','approved','on_hold','paid') and v_figs then
    raise exception 'Settlement figures are locked after verification' using errcode = '42501';
  end if;
  if old.status = 'paid' then raise exception 'Paid settlements are final' using errcode = '42501'; end if;

  if not v_sys and v_uid is not null then
    if v_figs and not public.has_permission(new.org_id, 'settlements.calculate') then
      raise exception 'Not allowed to change calculation figures' using errcode = '42501';
    end if;
    if v_pay and not public.has_permission(new.org_id, 'settlements.record_payment') then
      raise exception 'Not allowed to record payment details' using errcode = '42501';
    end if;
  end if;

  if new.authorised_by is distinct from old.authorised_by then
    if old.status <> 'approved' then raise exception 'Only approved settlements can be authorised'; end if;
    if v_uid is null or new.authorised_by is distinct from v_uid then raise exception 'authorised_by must be the caller' using errcode = '42501'; end if;
    if not public.has_permission(new.org_id, 'settlements.authorise_payment') then
      raise exception 'Not allowed to authorise payment' using errcode = '42501';
    end if;
    if v_uid = new.created_by or v_uid = old.approved_by then
      raise exception 'Payment must be authorised by someone other than the maker and the approver' using errcode = '42501';
    end if;
    select * into v_rule from public.workflow_rule(new.org_id, 'payment', new.payable);
    if v_rule.role_id is not null and not public.has_workflow_role(new.org_id, v_uid, v_rule.role_id) then
      raise exception 'Only users with the % role can authorise payment', v_rule.role_name using errcode = '42501'; end if;
    new.authorised_at := now();
  end if;

  if new.status is distinct from old.status then
    if not ((old.status, new.status) in (
        ('draft','pending_verification'),('pending_verification','draft'),('pending_verification','verified'),
        ('verified','approved'),('verified','on_hold'),('on_hold','verified'),
        ('approved','paid'),('approved','on_hold'),('draft','void'),('pending_verification','void'))) then
      raise exception 'Illegal status transition % -> %', old.status, new.status using errcode = '42501';
    end if;

    if not v_sys and v_uid is not null then
      if new.status = 'verified' and old.status = 'pending_verification' then
        raise exception 'Verification happens only through ASM and MR confirmations' using errcode = '42501';
      elsif new.status in ('pending_verification','void') or (new.status = 'draft') then
        if not public.has_permission(new.org_id, 'settlements.calculate') then raise exception 'Not allowed' using errcode = '42501'; end if;
      elsif new.status = 'approved' then
        if not public.has_permission(new.org_id, 'settlements.approve') then raise exception 'Not allowed to approve' using errcode = '42501'; end if;
      elsif new.status = 'on_hold' or (new.status = 'verified' and old.status = 'on_hold') then
        if not (public.has_permission(new.org_id, 'compliance.approve') or public.has_permission(new.org_id, 'settlements.approve')) then
          raise exception 'Not allowed to hold or release' using errcode = '42501'; end if;
      elsif new.status = 'paid' then
        if not public.has_permission(new.org_id, 'settlements.record_payment') then raise exception 'Not allowed to record payment' using errcode = '42501'; end if;
      end if;
    end if;

    if new.status = 'pending_verification' then
      new.submitted_at := now();
      if not (select applies from public.workflow_rule(new.org_id, 'asm', new.payable))
         and not (select applies from public.workflow_rule(new.org_id, 'mr', new.payable)) then
        new.status := 'verified'; new.locked_at := now();   -- this organisation does not require verification for this amount
      end if;
    end if;
    if new.status = 'draft' then delete from public.workflow_approvals where step = 'settlement' and entity_id = new.id; end if;

    if new.status = 'verified' and old.status = 'pending_verification' then
      foreach v_step in array array['asm','mr'] loop
        continue when not (select applies from public.workflow_rule(new.org_id, v_step, new.payable));
        select decision into v_dec from public.settlement_approvals
         where settlement_id = new.id and step = v_step and decided_at >= old.submitted_at
         order by id desc limit 1;
        if v_dec is distinct from 'approved' then
          raise exception 'Cannot verify: % confirmation missing or not approved', upper(v_step) using errcode = '42501';
        end if;
      end loop;
      new.locked_at := now();
    end if;

    if new.status = 'approved' then
      if v_uid is null then raise exception 'An authenticated approver is required' using errcode = '42501'; end if;
      select * into v_rule from public.workflow_rule(new.org_id, 'settlement', new.payable);
      if v_rule.applies and v_uid = new.created_by and not v_rule.allow_self then
        raise exception 'Maker-checker: creator cannot approve' using errcode = '42501'; end if;
      if v_rule.applies and v_rule.role_id is not null and not public.has_workflow_role(new.org_id, v_uid, v_rule.role_id) then
        raise exception 'Only users with the % role can approve settlements', v_rule.role_name using errcode = '42501'; end if;
      if v_rule.applies and v_rule.approvals > 1 and
         (select count(distinct approver) from public.workflow_approvals
           where step = 'settlement' and entity_id = new.id and approver is distinct from new.created_by) < v_rule.approvals then
        raise exception 'This settlement needs % approvals; % recorded', v_rule.approvals,
          (select count(distinct approver) from public.workflow_approvals where step = 'settlement' and entity_id = new.id) using errcode = '42501'; end if;
      select country into v_country from public.doctors where id = new.doctor_id;
      if not exists (select 1 from public.country_rule_packs
                      where org_id = new.org_id and country = v_country and status = 'approved') then
        raise exception 'Compliance gate: no approved rule pack for %', v_country using errcode = '42501';
      end if;
      new.approved_by := v_uid; new.approved_at := now();
    end if;

    if new.status = 'paid' then
      if new.authorised_by is null then raise exception 'Payment has not been authorised' using errcode = '42501'; end if;
      if coalesce(new.payment_reference,'') = '' then raise exception 'A payment reference is required' using errcode = '42501'; end if;
      new.paid_on := coalesce(new.paid_on, current_date);
    end if;

    if new.status = 'on_hold' and coalesce(new.hold_reason,'') = '' then
      raise exception 'A hold reason is required' using errcode = '42501';
    end if;
  elsif new.approved_by is distinct from old.approved_by then
    raise exception 'approved_by is system-managed' using errcode = '42501';
  end if;
  return new;
end $$;

