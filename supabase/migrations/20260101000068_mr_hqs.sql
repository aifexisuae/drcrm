-- An MR is linked to the HQ / Cities they cover, from a date to a date. Additive: one new table and a wider read policy.
-- Sales credit is not changed by this link: it still goes to the MR linked to both the doctor and the product.
-- (The older MR-to-Territory link table stays in the database but is no longer used on screen.) Run 64 to 67 first.
create table public.mr_hqs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  mr_id uuid not null,
  hq_id uuid not null,
  valid_from date not null default current_date,
  valid_to date,
  created_at timestamptz not null default now(),
  version int not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check (valid_to is null or valid_to >= valid_from),
  foreign key (org_id, mr_id) references public.mrs (org_id, id),
  foreign key (org_id, hq_id) references public.hq_cities (org_id, id),
  unique (org_id, id),
  unique (org_id, mr_id, hq_id, valid_from)
);
alter table public.mr_hqs enable row level security;
grant select, insert, update on public.mr_hqs to authenticated;
create policy mr_hqs_select on public.mr_hqs for select to authenticated using (public.has_permission(org_id, 'mrs.view'));
create policy mr_hqs_insert on public.mr_hqs for insert to authenticated with check (public.has_permission(org_id, 'mrs.manage'));
create policy mr_hqs_update on public.mr_hqs for update to authenticated using (public.has_permission(org_id, 'mrs.manage')) with check (public.has_permission(org_id, 'mrs.manage'));
create trigger mr_hqs_org_fixed before update on public.mr_hqs for each row execute function public.forbid_org_change();
create trigger mr_hqs_version_bump before update on public.mr_hqs for each row execute function public.master_version_bump();
create trigger mr_hqs_zz_audit after insert or update or delete on public.mr_hqs for each row execute function public.audit_row_change();

-- People who can view MRs can also read the HQ / City names on the MR pages.
create policy hq_cities_select_mrs on public.hq_cities for select to authenticated using (public.has_permission(org_id, 'mrs.view'));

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
         or (p_entity = 'mrs' and a.entity in ('mr_territories', 'mr_hqs') and a.details -> 'row' ->> 'mr_id' = p_id::text))
     order by a.id desc limit 100;
end $$;
revoke execute on function public.master_history(uuid, text, uuid) from public, anon;
grant execute on function public.master_history(uuid, text, uuid) to authenticated;
