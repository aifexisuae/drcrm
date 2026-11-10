-- =====================================================================
-- Row level security, grants and audit triggers
-- =====================================================================
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public from public, anon;

do $$
declare t text;
begin
  foreach t in array array['organizations','profiles','platform_admins','permissions','roles','role_permissions','memberships',
    'support_access_grants','audit_log','distributors','doctors','pharmacies','pharmacy_aliases','pharmacy_distributors',
    'doctor_pharmacy_map','rule_versions','country_rule_packs','commitments','advances','statement_files','statement_lines',
    'match_exceptions','settlements','settlement_lines','settlement_approvals','advance_applications','manual_adjustments',
    'notifications','notification_preferences','notification_outbox','ai_settings','ai_model_configs','ai_usage'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- ---------- platform / identity tables ----------
grant select on public.permissions to authenticated;
create policy permissions_read on public.permissions for select to authenticated using (true);

grant select on public.organizations to authenticated;
grant update (name, country, reporting_currency, require_mfa) on public.organizations to authenticated;
create policy org_select on public.organizations for select to authenticated
  using (public.is_member(id) or public.is_platform_admin());
create policy org_update on public.organizations for update to authenticated
  using (public.has_permission(id, 'org.manage')) with check (public.has_permission(id, 'org.manage'));

grant select on public.profiles to authenticated;
grant update (full_name) on public.profiles to authenticated;
create policy profiles_select on public.profiles for select to authenticated
  using (id = (select auth.uid()) or public.shares_org_with(id) or public.is_platform_admin());
create policy profiles_update on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- platform_admins: no policies => no API access at all.

grant select, insert, update, delete on public.roles to authenticated;
create policy roles_select on public.roles for select to authenticated
  using (public.is_member(org_id) or public.is_platform_admin());
create policy roles_insert on public.roles for insert to authenticated
  with check (public.has_permission(org_id, 'roles.manage') and is_system = false);
create policy roles_update on public.roles for update to authenticated
  using (public.has_permission(org_id, 'roles.manage')) with check (public.has_permission(org_id, 'roles.manage'));
create policy roles_delete on public.roles for delete to authenticated
  using (public.has_permission(org_id, 'roles.manage'));

grant select, insert, delete on public.role_permissions to authenticated;
create policy rp_select on public.role_permissions for select to authenticated
  using (public.is_member(org_id) or public.is_platform_admin());
create policy rp_insert on public.role_permissions for insert to authenticated
  with check (public.has_permission(org_id, 'roles.manage'));
create policy rp_delete on public.role_permissions for delete to authenticated
  using (public.has_permission(org_id, 'roles.manage'));

grant select, insert, update on public.memberships to authenticated;
create policy mem_select on public.memberships for select to authenticated
  using (user_id = (select auth.uid()) or public.has_permission(org_id, 'users.view') or public.is_platform_admin());
create policy mem_insert on public.memberships for insert to authenticated
  with check (public.has_permission(org_id, 'users.manage'));
create policy mem_update on public.memberships for update to authenticated
  using (public.has_permission(org_id, 'users.manage')) with check (public.has_permission(org_id, 'users.manage'));
revoke update on public.memberships from authenticated;
grant update (role_id, status, territory, manager_id) on public.memberships to authenticated;

grant select, insert, update on public.support_access_grants to authenticated;
create policy sag_select on public.support_access_grants for select to authenticated
  using (public.has_permission(org_id, 'users.view') or platform_admin_id = (select auth.uid()));
create policy sag_insert on public.support_access_grants for insert to authenticated
  with check (public.has_permission(org_id, 'support.grant') and granted_by = (select auth.uid()));
create policy sag_update on public.support_access_grants for update to authenticated
  using (public.has_permission(org_id, 'support.grant')) with check (public.has_permission(org_id, 'support.grant'));
revoke update on public.support_access_grants from authenticated;
grant update (revoked_at) on public.support_access_grants to authenticated;

grant select on public.audit_log to authenticated;
create policy audit_select on public.audit_log for select to authenticated
  using (org_id is not null and public.has_permission(org_id, 'audit.view'));

-- ---------- tenant data tables: view / manage / approve ----------
do $$
declare r record; scope text; sel text; mod text;
begin
  for r in select * from (values
    ('distributors',        'distributors.view', 'distributors.manage', null,                 'none'),
    ('doctors',             'doctors.view',      'doctors.manage',      null,                 'self'),
    ('pharmacies',          'pharmacies.view',   'pharmacies.manage',   null,                 'none'),
    ('pharmacy_aliases',    'pharmacies.view',   'pharmacies.manage',   null,                 'none'),
    ('pharmacy_distributors','pharmacies.view',  'pharmacies.manage',   null,                 'none'),
    ('doctor_pharmacy_map', 'pharmacies.view',   'pharmacies.manage',   'mappings.approve',   'doctor'),
    ('rule_versions',       'rules.view',        'rules.manage',        'rules.approve',      'none'),
    ('country_rule_packs',  'compliance.view',   'compliance.manage',   'compliance.approve', 'none'),
    ('commitments',         'commitments.view',  'commitments.manage',  'commitments.approve','doctor'),
    ('advances',            'advances.view',     'advances.manage',     'advances.approve',   'doctor'),
    ('statement_files',     'statements.view',   'statements.upload',   null,                 'none'),
    ('statement_lines',     'statements.view',   'statements.upload',   'exceptions.resolve', 'none'),
    ('match_exceptions',    'exceptions.view',   'exceptions.resolve',  null,                 'none'),
    ('settlements',         'settlements.view',  'settlements.calculate','settlements.approve','doctor'),
    ('settlement_lines',    'settlements.view',  'settlements.calculate',null,                'settlement'),
    ('advance_applications','settlements.view',  'settlements.calculate',null,                'settlement'),
    ('manual_adjustments',  'settlements.view',  'settlements.calculate','settlements.approve','settlement')
  ) as v(tbl, vperm, mperm, aperm, scope_kind) loop
    sel := format('public.has_permission(org_id, %L)', r.vperm);
    if r.scope_kind = 'self' then sel := sel || ' and public.can_see_doctor(org_id, id)';
    elsif r.scope_kind = 'doctor' then sel := sel || ' and public.can_see_doctor(org_id, doctor_id)';
    elsif r.scope_kind = 'settlement' then sel := sel || ' and public.can_see_settlement(org_id, settlement_id)'; end if;
    mod := format('public.has_permission(org_id, %L)', r.mperm);
    if r.aperm is not null then mod := '(' || mod || format(' or public.has_permission(org_id, %L))', r.aperm); end if;
    if r.scope_kind = 'self' then mod := mod || ' and public.can_see_doctor(org_id, id)';
    elsif r.scope_kind = 'doctor' then mod := mod || ' and public.can_see_doctor(org_id, doctor_id)';
    elsif r.scope_kind = 'settlement' then mod := mod || ' and public.can_see_settlement(org_id, settlement_id)'; end if;

    execute format('grant select, insert, update on public.%I to authenticated', r.tbl);
    execute format('create policy %I on public.%I for select to authenticated using (%s)', r.tbl || '_select', r.tbl, sel);
    execute format('create policy %I on public.%I for insert to authenticated with check (%s)', r.tbl || '_insert', r.tbl,
                   format('public.has_permission(org_id, %L)', r.mperm));
    execute format('create policy %I on public.%I for update to authenticated using (%s) with check (%s)', r.tbl || '_update', r.tbl, mod, mod);
  end loop;
end $$;
-- settlements are updated by several roles; the state-machine trigger decides which transition each may make
drop policy settlements_update on public.settlements;
create policy settlements_update on public.settlements for update to authenticated
  using ((public.has_permission(org_id, 'settlements.calculate') or public.has_permission(org_id, 'settlements.approve')
       or public.has_permission(org_id, 'settlements.authorise_payment') or public.has_permission(org_id, 'settlements.record_payment')
       or public.has_permission(org_id, 'compliance.approve')) and public.can_see_doctor(org_id, doctor_id))
  with check ((public.has_permission(org_id, 'settlements.calculate') or public.has_permission(org_id, 'settlements.approve')
       or public.has_permission(org_id, 'settlements.authorise_payment') or public.has_permission(org_id, 'settlements.record_payment')
       or public.has_permission(org_id, 'compliance.approve')) and public.can_see_doctor(org_id, doctor_id));

grant delete on public.advance_applications to authenticated;
create policy advance_applications_delete on public.advance_applications for delete to authenticated
  using (public.has_permission(org_id, 'settlements.calculate') and public.can_see_settlement(org_id, settlement_id));
grant delete on public.settlement_lines to authenticated;
create policy settlement_lines_delete on public.settlement_lines for delete to authenticated
  using (public.has_permission(org_id, 'settlements.calculate') and public.can_see_settlement(org_id, settlement_id));

-- Doctors cannot be created on behalf of someone else's scope check (insert policy has no scope), fine for managers.

-- settlement approvals: append-only, a person can only record their own decision for the step their permission allows
grant select, insert on public.settlement_approvals to authenticated;
grant usage, select on sequence public.settlement_approvals_id_seq to authenticated;
create policy sa_select on public.settlement_approvals for select to authenticated
  using (public.has_permission(org_id, 'settlements.view') and public.can_see_settlement(org_id, settlement_id));
create policy sa_insert on public.settlement_approvals for insert to authenticated
  with check (user_id = (select auth.uid())
    and public.can_see_settlement(org_id, settlement_id)
    and ((step = 'asm' and public.has_permission(org_id, 'settlements.verify_asm'))
      or (step = 'mr'  and public.has_permission(org_id, 'settlements.verify_mr'))));

-- ---------- notifications ----------
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
create policy notif_select on public.notifications for select to authenticated using (user_id = (select auth.uid()));
create policy notif_update on public.notifications for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

grant select, insert, update, delete on public.notification_preferences to authenticated;
create policy prefs_all on public.notification_preferences for all to authenticated
  using (user_id = (select auth.uid()) and public.is_member(org_id))
  with check (user_id = (select auth.uid()) and public.is_member(org_id));

-- outbox: server only (service role bypasses RLS)

-- ---------- AI ----------
grant select, insert, update on public.ai_settings to authenticated;
create policy ais_select on public.ai_settings for select to authenticated using (public.has_permission(org_id, 'ai.view'));
create policy ais_insert on public.ai_settings for insert to authenticated with check (public.has_permission(org_id, 'ai.manage'));
create policy ais_update on public.ai_settings for update to authenticated
  using (public.has_permission(org_id, 'ai.manage')) with check (public.has_permission(org_id, 'ai.manage'));

-- column-level: ciphertext is invisible to every client session
grant select (id, org_id, label, tier, provider, model, priority, enabled, max_output_tokens, input_cost_per_mtok, output_cost_per_mtok, created_at) on public.ai_model_configs to authenticated;
grant insert (org_id, label, tier, provider, model, priority, enabled, max_output_tokens, input_cost_per_mtok, output_cost_per_mtok) on public.ai_model_configs to authenticated;
grant update (label, tier, provider, model, priority, enabled, max_output_tokens, input_cost_per_mtok, output_cost_per_mtok) on public.ai_model_configs to authenticated;
grant delete on public.ai_model_configs to authenticated;
create policy aimc_select on public.ai_model_configs for select to authenticated using (public.has_permission(org_id, 'ai.view'));
create policy aimc_insert on public.ai_model_configs for insert to authenticated with check (public.has_permission(org_id, 'ai.manage'));
create policy aimc_update on public.ai_model_configs for update to authenticated
  using (public.has_permission(org_id, 'ai.manage')) with check (public.has_permission(org_id, 'ai.manage'));
create policy aimc_delete on public.ai_model_configs for delete to authenticated using (public.has_permission(org_id, 'ai.manage'));

grant select on public.ai_usage to authenticated;
create policy aiu_select on public.ai_usage for select to authenticated using (public.has_permission(org_id, 'ai.view'));

-- ---------- function privileges ----------
grant execute on function
  public.current_aal(), public.is_platform_admin(), public.is_member(uuid), public.has_permission(uuid, text),
  public.my_permissions(uuid), public.shares_org_with(uuid), public.can_see_doctor(uuid, uuid),
  public.can_see_settlement(uuid, uuid), public.verify_audit_chain(uuid), public.log_event(uuid, text, text, text, jsonb),
  public.ai_usage_this_month(uuid)
to authenticated;
revoke execute on function public.notify_user(uuid, uuid, text, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.notify_permission(uuid, text, text, text, text, text, text) from public, anon, authenticated;

-- ---------- audit triggers ----------
do $$
declare t text;
begin
  foreach t in array array['organizations','roles','role_permissions','memberships','support_access_grants',
    'distributors','doctors','pharmacies','pharmacy_aliases','doctor_pharmacy_map','rule_versions','country_rule_packs',
    'commitments','advances','statement_files','match_exceptions','settlements','settlement_approvals',
    'advance_applications','manual_adjustments','ai_settings','ai_model_configs'] loop
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.audit_row_change()', t || '_zz_audit', t);
  end loop;
end $$;

-- realtime for the notification bell (Supabase only)
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.notifications;
  end if;
end $$;
