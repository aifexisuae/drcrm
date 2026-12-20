-- MR master: a plain master record (no login) plus the territories each MR covers, with dates.
-- Additive: new tables, two new permissions, and the change-history function now also accepts MRs.
-- Run migration 63 first. MRs are never deleted, only made inactive, so sales history always keeps its MR.

insert into public.permissions (key, module, label, description, sort) values
 ('mrs.view','MRs','View MRs','See the MR list and the territories each MR covers',185),
 ('mrs.manage','MRs','Manage MRs','Add and edit MRs and the territories they cover',186)
on conflict (key) do nothing;

insert into public.role_permissions (role_id, org_id, permission_key)
select r.id, r.org_id, p.key
from public.roles r
join (values ('Org Admin','mrs.view'),('Org Admin','mrs.manage'),
             ('Sales Operations','mrs.view'),('Sales Operations','mrs.manage'),
             ('Finance Manager','mrs.view'),('Compliance Officer','mrs.view')) as p(role_name, key)
  on p.role_name = r.name
on conflict do nothing;

create table public.mrs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  code text not null check (length(btrim(code)) between 1 and 30),
  name text not null check (length(btrim(name)) between 2 and 120),
  active boolean not null default true,
  joined_on date,
  left_on date,
  created_at timestamptz not null default now(),
  version int not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check (left_on is null or joined_on is null or left_on >= joined_on),
  unique (org_id, id)
);
create unique index mrs_org_code on public.mrs (org_id, lower(btrim(code)));

create table public.mr_territories (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  mr_id uuid not null,
  territory_id uuid not null,
  valid_from date not null default current_date,
  valid_to date,
  created_at timestamptz not null default now(),
  version int not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check (valid_to is null or valid_to >= valid_from),
  foreign key (org_id, mr_id) references public.mrs (org_id, id),
  foreign key (org_id, territory_id) references public.territories (org_id, id),
  unique (org_id, id),
  unique (org_id, mr_id, territory_id, valid_from)
);

do $$
declare t text;
begin
  foreach t in array array['mrs', 'mr_territories'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('grant select, insert, update on public.%I to authenticated', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.has_permission(org_id, %L))', t || '_select', t, 'mrs.view');
    execute format('create policy %I on public.%I for insert to authenticated with check (public.has_permission(org_id, %L))', t || '_insert', t, 'mrs.manage');
    execute format('create policy %I on public.%I for update to authenticated using (public.has_permission(org_id, %L)) with check (public.has_permission(org_id, %L))', t || '_update', t, 'mrs.manage', 'mrs.manage');
    execute format('create trigger %I before update on public.%I for each row execute function public.forbid_org_change()', t || '_org_fixed', t);
    execute format('create trigger %I before update on public.%I for each row execute function public.master_version_bump()', t || '_version_bump', t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.audit_row_change()', t || '_zz_audit', t);
  end loop;
end $$;

-- Change history now also accepts an MR; the MR's territory additions and changes are listed with it.
create or replace function public.master_history(p_org uuid, p_entity text, p_id uuid)
returns table (id bigint, created_at timestamptz, actor_kind text, actor_name text, action text, entity text, details jsonb)
language plpgsql stable security definer set search_path = public as $$
declare v_perm text;
begin
  v_perm := case p_entity when 'doctors' then 'doctors.view' when 'pharmacies' then 'pharmacies.view'
                          when 'distributors' then 'distributors.view' when 'products' then 'products.view'
                          when 'mrs' then 'mrs.view' end;
  if v_perm is null then raise exception 'unsupported record type' using errcode = '22023'; end if;
  if not (public.has_permission(p_org, v_perm) or public.has_permission(p_org, 'audit.view')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
    select a.id, a.created_at, a.actor_kind, coalesce(nullif(p.full_name, ''), p.email), a.action, a.entity, a.details
      from public.audit_log a left join public.profiles p on p.id = a.actor_id
     where a.org_id = p_org
       and ((a.entity = p_entity and a.entity_id = p_id::text)
         or (p_entity = 'products' and a.entity = 'product_prices' and a.details -> 'row' ->> 'product_id' = p_id::text)
         or (p_entity = 'mrs' and a.entity = 'mr_territories' and a.details -> 'row' ->> 'mr_id' = p_id::text))
     order by a.id desc limit 100;
end $$;
revoke execute on function public.master_history(uuid, text, uuid) from public, anon;
grant execute on function public.master_history(uuid, text, uuid) to authenticated;
