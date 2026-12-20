-- Territory master list: the allowed values for a doctor's Territory and for the territories an MR covers.
-- Separate from HQ / Cities (an HQ and a territory can differ). Additive: one new table, nothing existing changes.
-- Uses the existing doctors.view / doctors.manage permissions, so no role needs changing.
-- Run migration 62 first. Every territory already typed on a doctor is copied into the list.
create table public.territories (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 80),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  version int not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  unique (org_id, id)
);
create unique index territories_org_name on public.territories (org_id, lower(btrim(name)));

alter table public.territories enable row level security;
grant select, insert, update on public.territories to authenticated;
create policy territories_select on public.territories for select to authenticated using (public.has_permission(org_id, 'doctors.view'));
create policy territories_insert on public.territories for insert to authenticated with check (public.has_permission(org_id, 'doctors.manage'));
create policy territories_update on public.territories for update to authenticated
  using (public.has_permission(org_id, 'doctors.manage')) with check (public.has_permission(org_id, 'doctors.manage'));
create trigger territories_org_fixed before update on public.territories for each row execute function public.forbid_org_change();
create trigger territories_version_bump before update on public.territories for each row execute function public.master_version_bump();
create trigger territories_zz_audit after insert or update or delete on public.territories for each row execute function public.audit_row_change();

insert into public.territories (org_id, name)
select distinct on (org_id, lower(btrim(territory))) org_id, btrim(territory) from public.doctors where territory is not null and btrim(territory) <> ''
on conflict do nothing;
