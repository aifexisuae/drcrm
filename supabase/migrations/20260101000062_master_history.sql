-- Change history for one master-data record (doctor, chemist, distributor, product), read from the audit log.
-- People who may view the record may see its history; they do not need the audit-log permission.
-- Read-only and additive. A product's history also lists its price additions.

create or replace function public.master_history(p_org uuid, p_entity text, p_id uuid)
returns table (id bigint, created_at timestamptz, actor_kind text, actor_name text, action text, entity text, details jsonb)
language plpgsql stable security definer set search_path = public as $$
declare v_perm text;
begin
  v_perm := case p_entity when 'doctors' then 'doctors.view' when 'pharmacies' then 'pharmacies.view'
                          when 'distributors' then 'distributors.view' when 'products' then 'products.view' end;
  if v_perm is null then raise exception 'unsupported record type' using errcode = '22023'; end if;
  if not (public.has_permission(p_org, v_perm) or public.has_permission(p_org, 'audit.view')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
    select a.id, a.created_at, a.actor_kind, coalesce(nullif(p.full_name, ''), p.email), a.action, a.entity, a.details
      from public.audit_log a left join public.profiles p on p.id = a.actor_id
     where a.org_id = p_org
       and ((a.entity = p_entity and a.entity_id = p_id::text)
         or (p_entity = 'products' and a.entity = 'product_prices' and a.details -> 'row' ->> 'product_id' = p_id::text))
     order by a.id desc limit 100;
end $$;

revoke execute on function public.master_history(uuid, text, uuid) from public, anon;
grant execute on function public.master_history(uuid, text, uuid) to authenticated;
