-- Stage 4 of the AI agents: Payout Review packs. The agent PREPARES a review pack for one doctor and period. It never saves or changes a settlement,
-- never approves, and never records or instructs a payment: those stay in the existing settlement workflow, with its maker-checker steps.
-- All figures in a pack are worked out by the existing settlement calculator, not written by the model. The pack records a fingerprint of the inputs, so a later
-- change (a revised statement, a resolved exception, a new rule or commitment) makes the pack visibly stale.
-- Nothing here changes an existing table. Run migrations 1 to 39 first.

create table public.payout_review_packs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  doctor_id uuid not null,
  period_start date not null,
  period_end date not null,
  case_id uuid,
  pack jsonb not null,                    -- figures from the calculator, blockers, notes, prior-period comparison
  fingerprint text not null,              -- hash of the inputs the figures came from
  narrative text not null check (length(narrative) between 10 and 2000),   -- the agent's plain-language explanation and suggested next steps
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  refreshed_at timestamptz not null default now(),
  check (period_end >= period_start),
  foreign key (org_id, doctor_id) references public.doctors(org_id, id) on delete cascade,
  unique (org_id, doctor_id, period_start, period_end)       -- one pack per doctor and period: a refresh replaces it, so a replay never makes a second
);
create index payout_review_packs_org on public.payout_review_packs (org_id, refreshed_at desc);

alter table public.payout_review_packs enable row level security;
revoke all on public.payout_review_packs from anon, authenticated;
grant select on public.payout_review_packs to authenticated;
-- Same visibility as settlements: you must be allowed to view settlements AND to see this doctor.
create policy payout_review_packs_select on public.payout_review_packs for select to authenticated
  using (public.has_permission(org_id, 'settlements.view') and public.can_see_doctor(org_id, doctor_id));
create trigger payout_review_packs_org_fixed before update on public.payout_review_packs for each row execute function public.forbid_org_change();
create trigger payout_review_packs_zz_audit after insert or update on public.payout_review_packs for each row execute function public.audit_row_change();

-- Is this person (not the database session) allowed to work on this doctor? Same rule as can_see_doctor, for a named user.
create or replace function public.agent_user_can_calculate(p_org uuid, p_user uuid, p_doctor uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_user is not null
     and exists (select 1 from public.memberships m join public.role_permissions rp on rp.role_id = m.role_id and rp.org_id = m.org_id
                  where m.org_id = p_org and m.user_id = p_user and m.status = 'active' and rp.permission_key = 'settlements.calculate')
     and (exists (select 1 from public.memberships m join public.role_permissions rp on rp.role_id = m.role_id and rp.org_id = m.org_id
                   where m.org_id = p_org and m.user_id = p_user and m.status = 'active' and rp.permission_key = 'data.scope_all')
          or exists (select 1 from public.doctors d where d.id = p_doctor and d.org_id = p_org and (d.mr_user_id = p_user or d.asm_user_id = p_user)))
$$;

-- The agent saves or refreshes the pack (service role only). One row per doctor and period.
create or replace function public.payout_pack_save(p_org uuid, p_user uuid, p_doctor uuid, p_start date, p_end date, p_case uuid, p_pack jsonb, p_fingerprint text, p_narrative text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  if not public.agent_user_can_calculate(p_org, p_user, p_doctor) then raise exception 'permission denied: this person may not review this doctor' using errcode = '42501'; end if;
  insert into public.payout_review_packs (org_id, doctor_id, period_start, period_end, case_id, pack, fingerprint, narrative, created_by)
  values (p_org, p_doctor, p_start, p_end, p_case, p_pack, p_fingerprint, p_narrative, p_user)
  on conflict (org_id, doctor_id, period_start, period_end)
  do update set case_id = excluded.case_id, pack = excluded.pack, fingerprint = excluded.fingerprint, narrative = excluded.narrative, refreshed_at = now()
  returning id into v;
  return v;
end $$;

revoke execute on function public.agent_user_can_calculate(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.agent_user_can_calculate(uuid,uuid,uuid) to service_role;
revoke execute on function public.payout_pack_save(uuid,uuid,uuid,date,date,uuid,jsonb,text,text) from public, anon, authenticated;
grant execute on function public.payout_pack_save(uuid,uuid,uuid,date,date,uuid,jsonb,text,text) to service_role;
