-- Stage 2 of the AI agents: distributor-scoped chemist mappings, with the evidence behind each one.
-- pharmacy_aliases stays as it is (organisation-wide names). A mapping is narrower: "on THIS distributor's statements, this printed
-- chemist text (and this PIN, when the source gave one) is THIS outlet". A rejected mapping is remembered so the same wrong guess is not made again.
-- Nothing here changes an existing table. Run migrations 1 to 37 first.

create table public.chemist_mappings (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  distributor_id uuid not null,
  raw_norm text not null check (length(raw_norm) between 2 and 200),     -- the printed chemist name, normalised, without the distributor's customer code
  pin text check (pin is null or pin ~ '^[0-9]{6}$'),                    -- the PIN the source showed, when it showed one
  pharmacy_id uuid not null,
  status text not null check (status in ('approved','rejected')),
  evidence jsonb not null default '{}'::jsonb,                           -- source file / row / line and what was compared
  case_id uuid,                                                          -- the agent case that proposed it, when there was one
  decided_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (org_id, distributor_id) references public.distributors(org_id, id) on delete cascade,
  foreign key (org_id, pharmacy_id) references public.pharmacies(org_id, id) on delete cascade
);
-- one approved answer per distributor + printed name + PIN; a rejection is kept per outlet
create unique index chemist_mappings_approved_uq on public.chemist_mappings (org_id, distributor_id, raw_norm, coalesce(pin, '')) where status = 'approved';
create unique index chemist_mappings_rejected_uq on public.chemist_mappings (org_id, distributor_id, raw_norm, coalesce(pin, ''), pharmacy_id) where status = 'rejected';
create index chemist_mappings_lookup on public.chemist_mappings (org_id, distributor_id, raw_norm);

alter table public.chemist_mappings enable row level security;
revoke all on public.chemist_mappings from anon, authenticated;
grant select on public.chemist_mappings to authenticated;
create policy chemist_mappings_select on public.chemist_mappings for select to authenticated using (public.has_permission(org_id, 'exceptions.view'));

create trigger chemist_mappings_org_fixed before update on public.chemist_mappings for each row execute function public.forbid_org_change();
create trigger chemist_mappings_zz_audit after insert or update or delete on public.chemist_mappings for each row execute function public.audit_row_change();

-- Approve (or reject) a mapping. Only people who may resolve exceptions; the service role (agent tools) goes through the same function with the acting person's id.
create or replace function public.chemist_mapping_decide(p_org uuid, p_distributor uuid, p_raw_norm text, p_pin text, p_pharmacy uuid, p_status text, p_evidence jsonb, p_case uuid, p_user uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_actor uuid := coalesce(auth.uid(), p_user);
begin
  if p_status not in ('approved','rejected') then raise exception 'status must be approved or rejected' using errcode = '22023'; end if;
  if auth.uid() is not null and not public.has_permission(p_org, 'exceptions.resolve') then raise exception 'permission denied: exceptions.resolve' using errcode = '42501'; end if;
  if auth.uid() is null and (p_user is null or not exists (
       select 1 from public.memberships m join public.role_permissions rp on rp.role_id = m.role_id and rp.org_id = m.org_id
       where m.org_id = p_org and m.user_id = p_user and m.status = 'active' and rp.permission_key = 'exceptions.resolve')) then
    raise exception 'permission denied: exceptions.resolve' using errcode = '42501';
  end if;
  if p_status = 'approved' then
    -- a name the reviewer once rejected for this outlet cannot be approved for it silently
    delete from public.chemist_mappings where org_id = p_org and distributor_id = p_distributor and raw_norm = p_raw_norm and coalesce(pin,'') = coalesce(p_pin,'') and pharmacy_id = p_pharmacy and status = 'rejected';
    insert into public.chemist_mappings (org_id, distributor_id, raw_norm, pin, pharmacy_id, status, evidence, case_id, decided_by)
    values (p_org, p_distributor, p_raw_norm, p_pin, p_pharmacy, 'approved', coalesce(p_evidence, '{}'::jsonb), p_case, v_actor)
    on conflict (org_id, distributor_id, raw_norm, coalesce(pin, '')) where status = 'approved'
    do update set pharmacy_id = excluded.pharmacy_id, evidence = excluded.evidence, case_id = excluded.case_id, decided_by = excluded.decided_by, created_at = now()
    returning id into v_id;
  else
    insert into public.chemist_mappings (org_id, distributor_id, raw_norm, pin, pharmacy_id, status, evidence, case_id, decided_by)
    values (p_org, p_distributor, p_raw_norm, p_pin, p_pharmacy, 'rejected', coalesce(p_evidence, '{}'::jsonb), p_case, v_actor)
    on conflict (org_id, distributor_id, raw_norm, coalesce(pin, ''), pharmacy_id) where status = 'rejected' do update set evidence = excluded.evidence
    returning id into v_id;
  end if;
  return v_id;
end $$;
revoke all on function public.chemist_mapping_decide(uuid,uuid,text,text,uuid,text,jsonb,uuid,uuid) from public, anon;
grant execute on function public.chemist_mapping_decide(uuid,uuid,text,text,uuid,text,jsonb,uuid,uuid) to authenticated, service_role;
