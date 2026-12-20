-- Two dated links: which MRs handle a product (product_mrs) and which MRs look after a doctor (doctor_mrs).
-- A sale finds its MR as the MR that is in both lists for that doctor and product on the sale date.
-- Rule enforced here, so screens and uploads cannot get around it: for one doctor, one product has only one MR at any date.
-- Additive: two new tables and one trigger. The existing single MR on a doctor is not touched (settlement checks use it).
-- Run migration 64 first.

create table public.product_mrs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  product_id uuid not null,
  mr_id uuid not null,
  valid_from date not null default current_date,
  valid_to date,
  created_at timestamptz not null default now(),
  version int not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check (valid_to is null or valid_to >= valid_from),
  foreign key (org_id, product_id) references public.products (org_id, id),
  foreign key (org_id, mr_id) references public.mrs (org_id, id),
  unique (org_id, id),
  unique (org_id, product_id, mr_id, valid_from)
);
create table public.doctor_mrs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  doctor_id uuid not null,
  mr_id uuid not null,
  valid_from date not null default current_date,
  valid_to date,
  created_at timestamptz not null default now(),
  version int not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check (valid_to is null or valid_to >= valid_from),
  foreign key (org_id, doctor_id) references public.doctors (org_id, id),
  foreign key (org_id, mr_id) references public.mrs (org_id, id),
  unique (org_id, id),
  unique (org_id, doctor_id, mr_id, valid_from)
);

-- Who may see / change: product links follow the product rights, doctor links follow the doctor rights.
alter table public.product_mrs enable row level security;
alter table public.doctor_mrs enable row level security;
grant select, insert, update on public.product_mrs, public.doctor_mrs to authenticated;
create policy product_mrs_select on public.product_mrs for select to authenticated using (public.has_permission(org_id, 'products.view') or public.has_permission(org_id, 'mrs.view'));
create policy product_mrs_insert on public.product_mrs for insert to authenticated with check (public.has_permission(org_id, 'products.manage'));
create policy product_mrs_update on public.product_mrs for update to authenticated using (public.has_permission(org_id, 'products.manage')) with check (public.has_permission(org_id, 'products.manage'));
create policy doctor_mrs_select on public.doctor_mrs for select to authenticated using (public.has_permission(org_id, 'doctors.view') or public.has_permission(org_id, 'mrs.view'));
create policy doctor_mrs_insert on public.doctor_mrs for insert to authenticated with check (public.has_permission(org_id, 'doctors.manage'));
create policy doctor_mrs_update on public.doctor_mrs for update to authenticated using (public.has_permission(org_id, 'doctors.manage')) with check (public.has_permission(org_id, 'doctors.manage'));

-- People who see doctors or products must be able to read an MR's name.
drop policy if exists mrs_select on public.mrs;
create policy mrs_select on public.mrs for select to authenticated using (
  public.has_permission(org_id, 'mrs.view') or public.has_permission(org_id, 'doctors.view') or public.has_permission(org_id, 'products.view'));

-- The clash check. Looks at every row (security definer) so a person who can only change one side still cannot create a clash.
create or replace function public.mr_link_clash() returns trigger language plpgsql security definer set search_path = public as $$
declare r record;
begin
  if tg_table_name = 'doctor_mrs' then
    select d.name as dname, pr.name as pname, m1.name as n1, m2.name as n2 into r
      from public.doctor_mrs o
      join public.product_mrs p1 on p1.org_id = new.org_id and p1.mr_id = new.mr_id
      join public.product_mrs p2 on p2.org_id = new.org_id and p2.mr_id = o.mr_id and p2.product_id = p1.product_id
      join public.doctors d on d.id = new.doctor_id
      join public.products pr on pr.id = p1.product_id
      join public.mrs m1 on m1.id = new.mr_id
      join public.mrs m2 on m2.id = o.mr_id
     where o.org_id = new.org_id and o.doctor_id = new.doctor_id and o.mr_id <> new.mr_id
       and greatest(new.valid_from, o.valid_from, p1.valid_from, p2.valid_from)
        <= least(coalesce(new.valid_to, 'infinity'), coalesce(o.valid_to, 'infinity'), coalesce(p1.valid_to, 'infinity'), coalesce(p2.valid_to, 'infinity'))
     limit 1;
  else
    select d.name as dname, pr.name as pname, m1.name as n1, m2.name as n2 into r
      from public.product_mrs o
      join public.doctor_mrs d1 on d1.org_id = new.org_id and d1.mr_id = new.mr_id
      join public.doctor_mrs d2 on d2.org_id = new.org_id and d2.doctor_id = d1.doctor_id and d2.mr_id = o.mr_id
      join public.doctors d on d.id = d1.doctor_id
      join public.products pr on pr.id = new.product_id
      join public.mrs m1 on m1.id = new.mr_id
      join public.mrs m2 on m2.id = o.mr_id
     where o.org_id = new.org_id and o.product_id = new.product_id and o.mr_id <> new.mr_id
       and greatest(new.valid_from, o.valid_from, d1.valid_from, d2.valid_from)
        <= least(coalesce(new.valid_to, 'infinity'), coalesce(o.valid_to, 'infinity'), coalesce(d1.valid_to, 'infinity'), coalesce(d2.valid_to, 'infinity'))
     limit 1;
  end if;
  if found then
    raise exception 'Not saved: % would have two MRs (% and %) for % in the same period. One product has only one MR per doctor.', r.dname, r.n1, r.n2, r.pname using errcode = '23P01';
  end if;
  return new;
end $$;
revoke execute on function public.mr_link_clash() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['product_mrs', 'doctor_mrs'] loop
    execute format('create trigger %I before update on public.%I for each row execute function public.forbid_org_change()', t || '_org_fixed', t);
    execute format('create trigger %I before update on public.%I for each row execute function public.master_version_bump()', t || '_version_bump', t);
    execute format('create trigger %I after insert or update on public.%I for each row execute function public.mr_link_clash()', t || '_clash', t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.audit_row_change()', t || '_zz_audit', t);
  end loop;
end $$;

-- Change history: a doctor's and a product's MR links are listed with them.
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
         or (p_entity = 'products' and a.entity = 'product_mrs' and a.details -> 'row' ->> 'product_id' = p_id::text)
         or (p_entity = 'doctors' and a.entity = 'doctor_mrs' and a.details -> 'row' ->> 'doctor_id' = p_id::text)
         or (p_entity = 'mrs' and a.entity = 'mr_territories' and a.details -> 'row' ->> 'mr_id' = p_id::text))
     order by a.id desc limit 100;
end $$;
revoke execute on function public.master_history(uuid, text, uuid) from public, anon;
grant execute on function public.master_history(uuid, text, uuid) to authenticated;
