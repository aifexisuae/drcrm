-- MR approval switched off. A medical representative is a plain record with no login, so nobody could confirm the MR step.
-- One switch per organisation keeps the door open: set organizations.mr_login_approval = true later (once an MR can be linked to a
-- login user) and the MR step works again exactly as before. Nothing is deleted: old MR approvals and the doctors' MR columns stay.
-- Safe to run twice.

alter table public.organizations add column if not exists mr_login_approval boolean not null default false;

-- The MR step only applies when the switch is on. Every other step is unchanged.
create or replace function public.workflow_rule(p_org uuid, p_step text, p_amount numeric default null)
returns table (applies boolean, approvals int, role_id uuid, role_name text, allow_self boolean, enabled boolean, threshold numeric)
language plpgsql stable security definer set search_path = public as $$
declare s public.org_workflow_settings%rowtype; v_on boolean; v_thr numeric; v_app boolean;
begin
  select * into s from public.org_workflow_settings where org_id = p_org and step = p_step;
  v_on := coalesce(s.enabled, true); v_thr := coalesce(s.threshold_amount, 0);
  if p_step = 'mr' and not coalesce((select o.mr_login_approval from public.organizations o where o.id = p_org), false) then v_on := false; end if;
  v_app := v_on and (v_thr = 0 or p_amount is null or p_amount > v_thr);
  return query select v_app,
    case when v_app then coalesce(s.approvals_required, 1) else 1 end,
    case when v_app then s.approver_role_id else null end,
    (select r.name from public.roles r where r.id = s.approver_role_id and v_app),
    case when v_app then coalesce(s.allow_self_approval, p_step in ('mr','asm')) else true end,
    v_on, v_thr;
end $$;
grant execute on function public.workflow_rule(uuid, text, numeric) to authenticated;

-- "Keep one verification step on": the MR step only counts while the switch is on.
create or replace function public.workflow_settings_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_asm boolean; v_mr boolean;
begin
  new.updated_by := (select auth.uid()); new.updated_at := now();
  if new.step in ('mr','asm') then
    v_asm := case when new.step = 'asm' then new.enabled else coalesce((select enabled from public.org_workflow_settings where org_id = new.org_id and step = 'asm'), true) end;
    v_mr  := case when new.step = 'mr'  then new.enabled else coalesce((select enabled from public.org_workflow_settings where org_id = new.org_id and step = 'mr'), true) end;
    v_mr  := v_mr and coalesce((select o.mr_login_approval from public.organizations o where o.id = new.org_id), false);
    if not v_asm and not v_mr then
      raise exception 'At least one of MR verification and ASM verification must stay on' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
