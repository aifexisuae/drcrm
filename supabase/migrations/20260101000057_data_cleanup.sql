-- Data clean-up (Administration): find out which chemists / doctors / distributors are in use, and delete the unused ones safely.
-- "Blocking" use = business history (statement lines, settlements, commitments, advances, statement files). Those records are never deleted.
-- "Removed with" = things that have no value without the record (aliases, distributor codes, doctor-chemist links, mappings, defaults). They go with it.
-- Additive: two new functions only. Run migrations 1 to 56 first.

create or replace function public.cleanup_perm(p_kind text) returns text language sql immutable as $$
  select case p_kind when 'chemist' then 'pharmacies.manage' when 'doctor' then 'doctors.manage' when 'distributor' then 'distributors.manage' end
$$;

-- What uses each of the given records. One row per record and source. blocks = true means the record cannot be deleted.
create or replace function public.cleanup_usage(p_org uuid, p_kind text, p_ids uuid[])
returns table (id uuid, source text, n bigint, blocks boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if public.cleanup_perm(p_kind) is null then raise exception 'unknown kind' using errcode = '22023'; end if;
  if not public.has_permission(p_org, public.cleanup_perm(p_kind)) then raise exception 'permission denied: %', public.cleanup_perm(p_kind) using errcode = '42501'; end if;
  if p_kind = 'chemist' then
    return query select t.pharmacy_id, 'sale lines'::text, count(*), true from public.statement_lines t where t.org_id = p_org and t.pharmacy_id = any(p_ids) group by t.pharmacy_id;
    return query select t.pharmacy_id, 'settlement lines'::text, count(*), true from public.settlement_lines t where t.org_id = p_org and t.pharmacy_id = any(p_ids) group by t.pharmacy_id;
    return query select t.pharmacy_id, 'aliases'::text, count(*), false from public.pharmacy_aliases t where t.org_id = p_org and t.pharmacy_id = any(p_ids) group by t.pharmacy_id;
    return query select t.pharmacy_id, 'distributor links'::text, count(*), false from public.pharmacy_distributors t where t.org_id = p_org and t.pharmacy_id = any(p_ids) group by t.pharmacy_id;
    return query select t.pharmacy_id, 'distributor names'::text, count(*), false from public.chemist_mappings t where t.org_id = p_org and t.pharmacy_id = any(p_ids) group by t.pharmacy_id;
    return query select t.pharmacy_id, 'doctor links'::text, count(*), false from public.doctor_pharmacy_map t where t.org_id = p_org and t.pharmacy_id = any(p_ids) group by t.pharmacy_id;
  elsif p_kind = 'doctor' then
    return query select t.doctor_id, 'settlements'::text, count(*), true from public.settlements t where t.org_id = p_org and t.doctor_id = any(p_ids) group by t.doctor_id;
    return query select t.doctor_id, 'commitments'::text, count(*), true from public.commitments t where t.org_id = p_org and t.doctor_id = any(p_ids) group by t.doctor_id;
    return query select t.doctor_id, 'advances'::text, count(*), true from public.advances t where t.org_id = p_org and t.doctor_id = any(p_ids) group by t.doctor_id;
    return query select t.doctor_id, 'chemist links'::text, count(*), false from public.doctor_pharmacy_map t where t.org_id = p_org and t.doctor_id = any(p_ids) group by t.doctor_id;
  else
    return query select t.distributor_id, 'statements'::text, count(*), true from public.statement_files t where t.org_id = p_org and t.distributor_id = any(p_ids) group by t.distributor_id;
    return query select t.distributor_id, 'sale lines'::text, count(*), true from public.statement_lines t where t.org_id = p_org and t.distributor_id = any(p_ids) group by t.distributor_id;
    return query select t.distributor_id, 'chemist links'::text, count(*), false from public.pharmacy_distributors t where t.org_id = p_org and t.distributor_id = any(p_ids) group by t.distributor_id;
    return query select t.distributor_id, 'chemist names'::text, count(*), false from public.chemist_mappings t where t.org_id = p_org and t.distributor_id = any(p_ids) group by t.distributor_id;
    return query select t.distributor_id, 'expected statements'::text, count(*), false from public.expected_statements t where t.org_id = p_org and t.distributor_id = any(p_ids) group by t.distributor_id;
  end if;
end $$;

-- Delete the records that nothing blocks (re-checked here, inside one transaction), together with what has no value without them.
-- Returns how many were deleted and how many were skipped because they are in use. At most 500 per call.
create or replace function public.cleanup_delete(p_org uuid, p_kind text, p_ids uuid[])
returns table (deleted int, skipped int)
language plpgsql security definer set search_path = public as $$
declare v_ok uuid[]; v_del int := 0; v_in uuid[];
begin
  if public.cleanup_perm(p_kind) is null then raise exception 'unknown kind' using errcode = '22023'; end if;
  if not public.has_permission(p_org, public.cleanup_perm(p_kind)) then raise exception 'permission denied: %', public.cleanup_perm(p_kind) using errcode = '42501'; end if;
  v_in := (select coalesce(array_agg(distinct x), '{}') from unnest(p_ids) x);
  if coalesce(array_length(v_in, 1), 0) = 0 then return query select 0, 0; return; end if;
  if array_length(v_in, 1) > 500 then raise exception 'Delete at most 500 records at a time.' using errcode = '22023'; end if;
  v_ok := (select coalesce(array_agg(x), '{}') from unnest(v_in) x
           where not exists (select 1 from public.cleanup_usage(p_org, p_kind, array[x]) u where u.blocks));
  if coalesce(array_length(v_ok, 1), 0) > 0 then
    if p_kind = 'chemist' then
      update public.match_exceptions set suggested_pharmacy_id = null where org_id = p_org and suggested_pharmacy_id = any(v_ok);
      delete from public.doctor_pharmacy_map where org_id = p_org and pharmacy_id = any(v_ok);
      delete from public.pharmacies where org_id = p_org and id = any(v_ok);
    elsif p_kind = 'doctor' then
      delete from public.doctor_pharmacy_map where org_id = p_org and doctor_id = any(v_ok);
      delete from public.doctors where org_id = p_org and id = any(v_ok);
    else
      delete from public.agent_rules where org_id = p_org and distributor_id = any(v_ok);
      delete from public.user_upload_defaults where org_id = p_org and distributor_id = any(v_ok);
      delete from public.distributors where org_id = p_org and id = any(v_ok);
    end if;
    get diagnostics v_del = row_count;
  end if;
  return query select v_del, array_length(v_in, 1) - coalesce(array_length(v_ok, 1), 0);
end $$;

revoke all on function public.cleanup_usage(uuid, text, uuid[]) from public, anon;
revoke all on function public.cleanup_delete(uuid, text, uuid[]) from public, anon;
grant execute on function public.cleanup_usage(uuid, text, uuid[]) to authenticated, service_role;
grant execute on function public.cleanup_delete(uuid, text, uuid[]) to authenticated, service_role;
