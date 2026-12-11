-- HQ / City master list: the allowed values for a doctor's HQ / City. Additive: one new table, nothing existing changes.
-- Uses the existing doctors.view / doctors.manage permissions, so no role needs changing.
-- Run migration 49 first. Any HQ already typed on a doctor is copied into the list.
create table public.hq_cities (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, id)
);
create unique index hq_cities_org_name on public.hq_cities (org_id, lower(btrim(name)));

alter table public.hq_cities enable row level security;
grant select, insert, update on public.hq_cities to authenticated;
create policy hq_cities_select on public.hq_cities for select to authenticated using (public.has_permission(org_id, 'doctors.view'));
create policy hq_cities_insert on public.hq_cities for insert to authenticated with check (public.has_permission(org_id, 'doctors.manage'));
create policy hq_cities_update on public.hq_cities for update to authenticated
  using (public.has_permission(org_id, 'doctors.manage')) with check (public.has_permission(org_id, 'doctors.manage'));
create trigger hq_cities_org_fixed before update on public.hq_cities for each row execute function public.forbid_org_change();
create trigger hq_cities_zz_audit after insert or update or delete on public.hq_cities for each row execute function public.audit_row_change();

insert into public.hq_cities (org_id, name)
select distinct on (org_id, lower(btrim(hq))) org_id, btrim(hq) from public.doctors where hq is not null and btrim(hq) <> ''
on conflict do nothing;
