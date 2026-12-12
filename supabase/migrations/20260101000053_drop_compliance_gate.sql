-- Settlement approval no longer needs an approved country rule pack.
-- The rest of the settlement guard is unchanged (maker-checker, verification, locked figures, third-person payment authorisation).
-- Additive: the Compliance data stays in place; only the blocking check is removed.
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
