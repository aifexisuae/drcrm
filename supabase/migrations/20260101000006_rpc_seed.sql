-- =====================================================================
-- Onboarding RPCs (platform admin) and default role templates
-- =====================================================================

create or replace function public.seed_org_roles(p_org uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('app.bypass_escalation', 'on', true);
  insert into public.roles (org_id, name, description, is_system) values
    (p_org, 'Org Admin',            'Full control of the organisation, users and roles', true),
    (p_org, 'Finance Manager',      'Advances, rules, final approval and payment', true),
    (p_org, 'Compliance Officer',   'Mappings, commitments, country rule packs and audit', true),
    (p_org, 'Sales Operations',     'Distributor statements, matching and calculations', true),
    (p_org, 'Area Sales Manager',   'Verifies business for own territory (ASM step)', true),
    (p_org, 'Medical Representative','Verifies business for own doctors (MR step)', true),
    (p_org, 'Viewer',               'Read-only access across the organisation', true);

  insert into public.role_permissions (role_id, org_id, permission_key)
  select r.id, p_org, p.key
  from public.roles r
  join (values
    ('Org Admin', null::text),
    ('Finance Manager', 'dashboard.view'),('Finance Manager', 'org.view'),('Finance Manager', 'doctors.view'),('Finance Manager', 'pharmacies.view'),
    ('Finance Manager', 'distributors.view'),('Finance Manager', 'commitments.view'),('Finance Manager', 'advances.view'),
    ('Finance Manager', 'advances.manage'),('Finance Manager', 'advances.approve'),('Finance Manager', 'rules.view'),
    ('Finance Manager', 'rules.manage'),('Finance Manager', 'rules.approve'),('Finance Manager', 'settlements.view'),
    ('Finance Manager', 'settlements.approve'),('Finance Manager', 'settlements.authorise_payment'),
    ('Finance Manager', 'settlements.record_payment'),('Finance Manager', 'statements.view'),('Finance Manager', 'reports.export'),
    ('Finance Manager', 'data.scope_all'),('Finance Manager', 'audit.view'),('Finance Manager', 'ai.use'),
    ('Compliance Officer', 'dashboard.view'),('Compliance Officer', 'org.view'),('Compliance Officer', 'doctors.view'),
    ('Compliance Officer', 'pharmacies.view'),('Compliance Officer', 'mappings.approve'),('Compliance Officer', 'commitments.view'),
    ('Compliance Officer', 'commitments.approve'),('Compliance Officer', 'advances.view'),('Compliance Officer', 'rules.view'),
    ('Compliance Officer', 'rules.approve'),('Compliance Officer', 'compliance.view'),('Compliance Officer', 'compliance.manage'),
    ('Compliance Officer', 'compliance.approve'),('Compliance Officer', 'settlements.view'),('Compliance Officer', 'statements.view'),
    ('Compliance Officer', 'exceptions.view'),('Compliance Officer', 'audit.view'),('Compliance Officer', 'reports.export'),
    ('Compliance Officer', 'data.scope_all'),('Compliance Officer', 'support.grant'),
    ('Sales Operations', 'dashboard.view'),('Sales Operations', 'org.view'),('Sales Operations', 'distributors.view'),
    ('Sales Operations', 'distributors.manage'),('Sales Operations', 'pharmacies.view'),('Sales Operations', 'pharmacies.manage'),
    ('Sales Operations', 'doctors.view'),('Sales Operations', 'commitments.view'),('Sales Operations', 'statements.view'),
    ('Sales Operations', 'statements.upload'),('Sales Operations', 'exceptions.view'),('Sales Operations', 'exceptions.resolve'),
    ('Sales Operations', 'settlements.view'),('Sales Operations', 'settlements.calculate'),('Sales Operations', 'data.scope_all'),
    ('Sales Operations', 'ai.use'),
    ('Area Sales Manager', 'dashboard.view'),('Area Sales Manager', 'doctors.view'),('Area Sales Manager', 'doctors.manage'),
    ('Area Sales Manager', 'pharmacies.view'),('Area Sales Manager', 'pharmacies.manage'),('Area Sales Manager', 'commitments.view'),
    ('Area Sales Manager', 'commitments.manage'),('Area Sales Manager', 'settlements.view'),('Area Sales Manager', 'settlements.verify_asm'),
    ('Area Sales Manager', 'exceptions.view'),('Area Sales Manager', 'exceptions.resolve'),('Area Sales Manager', 'ai.use'),
    ('Medical Representative', 'dashboard.view'),('Medical Representative', 'doctors.view'),('Medical Representative', 'pharmacies.view'),
    ('Medical Representative', 'pharmacies.manage'),('Medical Representative', 'commitments.view'),
    ('Medical Representative', 'settlements.view'),('Medical Representative', 'settlements.verify_mr'),('Medical Representative', 'ai.use'),
    ('Viewer', 'dashboard.view'),('Viewer', 'org.view'),('Viewer', 'doctors.view'),('Viewer', 'pharmacies.view'),
    ('Viewer', 'distributors.view'),('Viewer', 'commitments.view'),('Viewer', 'advances.view'),('Viewer', 'rules.view'),
    ('Viewer', 'compliance.view'),('Viewer', 'statements.view'),('Viewer', 'exceptions.view'),('Viewer', 'settlements.view'),
    ('Viewer', 'data.scope_all')
  ) as p(role_name, key) on p.role_name = r.name
  where r.org_id = p_org and p.key is not null
  union
  select r.id, p_org, pm.key from public.roles r cross join public.permissions pm
  where r.org_id = p_org and r.name = 'Org Admin';
end $$;
revoke execute on function public.seed_org_roles(uuid) from public, anon, authenticated;

create or replace function public.platform_create_organization(
  p_name text, p_slug text, p_country text default 'AE', p_currency text default 'AED', p_plan text default 'pilot')
returns uuid language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_uid uuid := (select auth.uid());
begin
  if not public.is_platform_admin() then raise exception 'Platform admin with MFA required' using errcode = '42501'; end if;
  perform set_config('app.bypass_escalation', 'on', true);
  insert into public.organizations (name, slug, country, reporting_currency, plan, require_mfa, created_by)
  values (p_name, p_slug, p_country, p_currency, p_plan, true, v_uid) returning id into v_org;
  perform public.seed_org_roles(v_org);
  perform set_config('app.bypass_creator', 'on', true);
  insert into public.rule_versions (org_id, version, business_base, status, created_by, approved_by, approved_at, active_from)
  values (v_org, 1, 'net', 'active', null, v_uid, now(), current_date);
  perform set_config('app.bypass_creator', 'off', true);
  perform public.audit_write(v_org, 'platform.org_created', 'organizations', v_org::text,
          jsonb_build_object('name', p_name, 'slug', p_slug, 'country', p_country));
  return v_org;
end $$;

create or replace function public.platform_add_member(p_org uuid, p_user uuid, p_role_name text, p_manager uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_role uuid; v_id uuid;
begin
  if not public.is_platform_admin() then raise exception 'Platform admin with MFA required' using errcode = '42501'; end if;
  select id into v_role from public.roles where org_id = p_org and name = p_role_name;
  if v_role is null then raise exception 'Unknown role %', p_role_name; end if;
  perform set_config('app.bypass_escalation', 'on', true);
  insert into public.memberships (org_id, user_id, role_id, status, manager_id, created_by)
  values (p_org, p_user, v_role, 'invited', p_manager, (select auth.uid()))
  on conflict (org_id, user_id) do update set role_id = excluded.role_id
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.platform_set_org_status(p_org uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Platform admin with MFA required' using errcode = '42501'; end if;
  if p_status not in ('active','suspended') then raise exception 'bad status'; end if;
  update public.organizations set status = p_status where id = p_org;
  perform public.audit_write(p_org, 'platform.org_' || p_status, 'organizations', p_org::text, '{}'::jsonb);
end $$;

-- Operator console: structure only. No business data crosses this boundary.
create or replace function public.platform_org_stats()
returns table (org_id uuid, name text, slug text, country text, status text, plan text, members bigint, active_members bigint, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Platform admin with MFA required' using errcode = '42501'; end if;
  return query
    select o.id, o.name, o.slug, o.country, o.status, o.plan,
           count(m.id), count(m.id) filter (where m.status = 'active'), o.created_at
    from public.organizations o left join public.memberships m on m.org_id = o.id
    group by o.id order by o.created_at desc;
end $$;

create or replace function public.activate_my_memberships() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.memberships m set status = 'active'
   where m.user_id = (select auth.uid()) and m.status = 'invited'
     and exists (select 1 from public.organizations o where o.id = m.org_id and o.status = 'active');
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.my_memberships()
returns table (org_id uuid, slug text, name text, status text, role_name text, org_status text, require_mfa boolean)
language sql stable security definer set search_path = public as $$
  select o.id, o.slug, o.name, m.status, r.name, o.status, o.require_mfa
  from public.memberships m
  join public.organizations o on o.id = m.org_id
  join public.roles r on r.id = m.role_id
  where m.user_id = (select auth.uid()) and m.status in ('active','invited')
$$;

create or replace function public.list_support_admins() returns table (user_id uuid, email text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (
    select 1 from public.memberships m join public.role_permissions rp on rp.role_id = m.role_id
    where m.user_id = (select auth.uid()) and m.status = 'active' and rp.permission_key = 'support.grant') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query select pa.user_id, p.email from public.platform_admins pa join public.profiles p on p.id = pa.user_id;
end $$;

-- Routing helper: lets a signed-in user learn only whether THEY are a platform admin (ignores MFA level).
create or replace function public.am_i_platform_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.platform_admins where user_id = (select auth.uid()))
$$;

grant execute on function
  public.am_i_platform_admin(), public.platform_create_organization(text, text, text, text, text), public.platform_add_member(uuid, uuid, text, uuid),
  public.platform_set_org_status(uuid, text), public.platform_org_stats(), public.activate_my_memberships(),
  public.my_memberships(), public.list_support_admins()
to authenticated;
