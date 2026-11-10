-- =====================================================================
-- Access helpers, integrity triggers and the immutable audit log
-- =====================================================================

-- ---------- identity helpers ----------
create or replace function public.current_aal() returns text
language sql stable as $$ select coalesce(auth.jwt() ->> 'aal', 'aal1') $$;

create or replace function public.is_platform_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.platform_admins where user_id = (select auth.uid()))
     and public.current_aal() = 'aal2'
$$;

create or replace function public.is_member(p_org uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.memberships m
    join public.organizations o on o.id = m.org_id
    where m.org_id = p_org and m.user_id = (select auth.uid())
      and m.status = 'active' and o.status = 'active')
$$;

-- The single gate every RLS policy goes through.
create or replace function public.has_permission(p_org uuid, p_perm text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := (select auth.uid());
  v_org public.organizations%rowtype;
  v_ok boolean;
begin
  if v_uid is null then return false; end if;
  select * into v_org from public.organizations where id = p_org;
  if not found or v_org.status <> 'active' then return false; end if;

  select exists (
    select 1 from public.memberships m
    join public.role_permissions rp on rp.role_id = m.role_id and rp.org_id = m.org_id
    where m.org_id = p_org and m.user_id = v_uid and m.status = 'active'
      and rp.permission_key = p_perm) into v_ok;

  if v_ok then
    if v_org.require_mfa and public.current_aal() <> 'aal2' then return false; end if;
    return true;
  end if;

  -- Platform support: read-only, only with a live tenant-issued grant, only with MFA.
  if (p_perm like '%.view' or p_perm = 'data.scope_all') and public.is_platform_admin() and exists (
      select 1 from public.support_access_grants g
      where g.org_id = p_org and g.platform_admin_id = v_uid
        and g.revoked_at is null and g.expires_at > now()) then
    return true;
  end if;
  return false;
end $$;

create or replace function public.my_permissions(p_org uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct rp.permission_key order by rp.permission_key), '{}')
  from public.memberships m
  join public.role_permissions rp on rp.role_id = m.role_id and rp.org_id = m.org_id
  join public.organizations o on o.id = m.org_id and o.status = 'active'
  where m.org_id = p_org and m.user_id = (select auth.uid()) and m.status = 'active'
    and (not o.require_mfa or public.current_aal() = 'aal2')
$$;

create or replace function public.shares_org_with(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.memberships a
    join public.memberships b on a.org_id = b.org_id
    where a.user_id = (select auth.uid()) and a.status = 'active'
      and b.user_id = p_user and public.has_permission(a.org_id, 'users.view'))
$$;

-- ---------- new auth user -> profile ----------
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, lower(new.email), nullif(new.raw_user_meta_data ->> 'full_name', ''))
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
for each row execute function public.handle_new_user();

-- ---------- integrity triggers ----------
create or replace function public.forbid_org_change() returns trigger
language plpgsql as $$
begin
  if new.org_id is distinct from old.org_id then
    raise exception 'org_id is immutable' using errcode = '42501';
  end if;
  return new;
end $$;

create or replace function public.set_role_permission_org() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  select org_id into new.org_id from public.roles where id = new.role_id;
  if new.org_id is null then raise exception 'unknown role'; end if;
  return new;
end $$;
create trigger rp_0_set_org before insert on public.role_permissions
for each row execute function public.set_role_permission_org();

create or replace function public.protect_system_roles() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.is_system then raise exception 'System roles cannot be deleted' using errcode = '42501'; end if;
    return old;
  end if;
  if old.is_system and (new.name <> old.name or new.is_system <> old.is_system) then
    raise exception 'System roles cannot be renamed' using errcode = '42501';
  end if;
  if new.is_system and not old.is_system then raise exception 'Cannot promote a role to system'; end if;
  return new;
end $$;
create trigger roles_protect before update or delete on public.roles
for each row execute function public.protect_system_roles();

-- Org Admin must always keep the permissions needed to administer the tenant.
create or replace function public.protect_admin_permissions() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_role public.roles%rowtype;
begin
  select * into v_role from public.roles where id = old.role_id;
  if not found then return old; end if;
  if v_role.is_system and v_role.name = 'Org Admin'
     and old.permission_key in ('users.view','users.manage','roles.view','roles.manage','org.view','org.manage') then
    raise exception 'Org Admin must keep % permission', old.permission_key using errcode = '42501';
  end if;
  return old;
end $$;
create trigger rp_protect_admin before delete on public.role_permissions
for each row execute function public.protect_admin_permissions();

-- The organisation must always retain at least one active Org Admin.
create or replace function public.ensure_org_admin_remains() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_org uuid := coalesce(old.org_id, new.org_id);
begin
  if not exists (select 1 from public.organizations where id = v_org) then return null; end if;
  if not exists (
    select 1 from public.memberships m join public.roles r on r.id = m.role_id
    where m.org_id = v_org and m.status in ('active','invited') and r.is_system and r.name = 'Org Admin') then
    raise exception 'Organisation must keep at least one Org Admin' using errcode = '42501';
  end if;
  return null;
end $$;
create constraint trigger memberships_keep_admin after update or delete on public.memberships
deferrable initially immediate for each row execute function public.ensure_org_admin_remains();

-- No privilege escalation: you cannot hand out a permission you do not hold yourself.
create or replace function public.prevent_escalation() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := (select auth.uid()); v_missing text;
begin
  if v_uid is null or coalesce(current_setting('app.bypass_escalation', true), '') = 'on' then return new; end if;
  if tg_table_name = 'role_permissions' then
    if not public.has_permission(new.org_id, new.permission_key) then
      raise exception 'Cannot grant permission you do not hold: %', new.permission_key using errcode = '42501';
    end if;
  elsif tg_table_name = 'memberships' then
    if tg_op = 'INSERT' or new.role_id is distinct from old.role_id then
      select rp.permission_key into v_missing from public.role_permissions rp
      where rp.role_id = new.role_id and not public.has_permission(new.org_id, rp.permission_key) limit 1;
      if v_missing is not null then
        raise exception 'Cannot assign a role containing permission you do not hold: %', v_missing using errcode = '42501';
      end if;
    end if;
  end if;
  return new;
end $$;
create trigger rp_no_escalation before insert on public.role_permissions
for each row execute function public.prevent_escalation();
create trigger memberships_no_escalation before insert or update on public.memberships
for each row execute function public.prevent_escalation();

create trigger orgs_no_org_change before update on public.roles for each row execute function public.forbid_org_change();
create trigger memberships_no_org_change before update on public.memberships for each row execute function public.forbid_org_change();

-- ---------- immutable, hash-chained audit log ----------
create table public.audit_log (
  id bigint generated always as identity primary key,
  org_id uuid references public.organizations(id) on delete restrict,
  actor_id uuid,
  actor_kind text not null default 'tenant' check (actor_kind in ('tenant','platform','system')),
  action text not null,
  entity text not null,
  entity_id text,
  details jsonb not null default '{}'::jsonb,
  prev_hash text,
  hash text not null,
  created_at timestamptz not null default clock_timestamp()
);
create index audit_log_org_idx on public.audit_log (org_id, id);

create or replace function public.audit_block_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'audit_log is append-only' using errcode = '42501';
end $$;
create trigger audit_no_update before update or delete on public.audit_log
for each row execute function public.audit_block_mutation();
create trigger audit_no_truncate before truncate on public.audit_log
for each statement execute function public.audit_block_mutation();

create or replace function public.audit_write(
  p_org uuid, p_action text, p_entity text, p_entity_id text, p_details jsonb)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_prev text; v_ts timestamptz := clock_timestamp(); v_actor uuid := (select auth.uid());
  v_kind text; v_hash text; v_id bigint;
begin
  perform pg_advisory_xact_lock(hashtext(coalesce(p_org::text, 'platform')));
  select hash into v_prev from public.audit_log
   where org_id is not distinct from p_org order by id desc limit 1;
  v_kind := case
    when v_actor is null then 'system'
    when exists (select 1 from public.platform_admins where user_id = v_actor)
         and not exists (select 1 from public.memberships where org_id = p_org and user_id = v_actor) then 'platform'
    else 'tenant' end;
  v_hash := encode(sha256(convert_to(
      coalesce(v_prev,'') || '|' || coalesce(p_org::text,'') || '|' || coalesce(v_actor::text,'') || '|' ||
      p_action || '|' || p_entity || '|' || coalesce(p_entity_id,'') || '|' ||
      coalesce(p_details::text,'') || '|' || to_char(v_ts at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US'), 'UTF8')), 'hex');
  insert into public.audit_log (org_id, actor_id, actor_kind, action, entity, entity_id, details, prev_hash, hash, created_at)
  values (p_org, v_actor, v_kind, p_action, p_entity, p_entity_id, coalesce(p_details,'{}'::jsonb), v_prev, v_hash, v_ts)
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function public.audit_write(uuid, text, text, text, jsonb) from public, anon, authenticated;

-- Members can record application events (exports, logins) about themselves. Actor is forced to the caller.
create or replace function public.log_event(p_org uuid, p_action text, p_entity text, p_entity_id text, p_details jsonb default '{}')
returns bigint language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member(p_org) then raise exception 'not a member' using errcode = '42501'; end if;
  if p_action not in ('login','logout','export','download','view_sensitive','ai_call','mfa_enrolled') then
    raise exception 'unsupported event %', p_action;
  end if;
  return public.audit_write(p_org, p_action, p_entity, p_entity_id, p_details);
end $$;

create or replace function public.audit_row_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_raw_new jsonb; v_raw_old jsonb; v_new jsonb; v_old jsonb; v_org uuid; v_id text; v_details jsonb; v_changed jsonb;
begin
  v_raw_new := case when tg_op = 'DELETE' then null else to_jsonb(new) end;
  v_raw_old := case when tg_op = 'INSERT' then null else to_jsonb(old) end;
  v_new := v_raw_new - 'api_key_encrypted';
  v_old := v_raw_old - 'api_key_encrypted';
  v_org := coalesce((coalesce(v_new, v_old) ->> 'org_id')::uuid,
                    case when tg_table_name = 'organizations' then (coalesce(v_new, v_old) ->> 'id')::uuid end);
  v_id := coalesce(coalesce(v_new, v_old) ->> 'id',
                   (coalesce(v_new, v_old) ->> 'role_id') || ':' || (coalesce(v_new, v_old) ->> 'permission_key'));
  if tg_op = 'UPDATE' then
    select coalesce(jsonb_object_agg(k, jsonb_build_object('old', v_old -> k, 'new', v_new -> k)), '{}'::jsonb)
      into v_changed from jsonb_object_keys(v_new) k where v_new -> k is distinct from v_old -> k;
    if (v_raw_new -> 'api_key_encrypted') is distinct from (v_raw_old -> 'api_key_encrypted') then
      v_changed := v_changed || jsonb_build_object('api_key', jsonb_build_object('rotated', true));
    end if;
    if v_changed = '{}'::jsonb then return new; end if;
    v_details := jsonb_build_object('changed', v_changed);
  else
    v_details := jsonb_build_object('row', coalesce(v_new, v_old));
  end if;
  perform public.audit_write(v_org, lower(tg_op), tg_table_name, v_id, v_details);
  return coalesce(new, old);
end $$;

create or replace function public.verify_audit_chain(p_org uuid) returns bigint
language plpgsql stable security definer set search_path = public as $$
declare r record; v_prev text := null; v_expect text;
begin
  if not (public.has_permission(p_org, 'audit.view') or (select auth.uid()) is null) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  for r in select * from public.audit_log where org_id is not distinct from p_org order by id loop
    if r.prev_hash is distinct from v_prev then return r.id; end if;
    v_expect := encode(sha256(convert_to(
      coalesce(v_prev,'') || '|' || coalesce(r.org_id::text,'') || '|' || coalesce(r.actor_id::text,'') || '|' ||
      r.action || '|' || r.entity || '|' || coalesce(r.entity_id,'') || '|' ||
      coalesce(r.details::text,'') || '|' || to_char(r.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US'), 'UTF8')), 'hex');
    if v_expect <> r.hash then return r.id; end if;
    v_prev := r.hash;
  end loop;
  return null;  -- chain intact
end $$;
