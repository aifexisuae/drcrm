-- Import agent: sources it watches (email, SFTP, cloud folder, webhook), rules that say what each file is, runs, and an inbox of every file it saw.
-- Also: the application-event allow-list of log_event is widened to the events the app already tries to record (they were being refused).

-- ---------- audit events the application records ----------
create or replace function public.log_event(p_org uuid, p_action text, p_entity text, p_entity_id text, p_details jsonb default '{}')
returns bigint language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member(p_org) then raise exception 'not a member' using errcode = '42501'; end if;
  if not (p_action in ('login','logout','export','download','view_sensitive','ai_call','mfa_enrolled',
                       'demo.viewed','statement.pdf_read','user.invited','role.permissions_changed',
                       'ai.settings_changed','ai.model_added','ai.key_rotated',
                       'agent.secret_changed','agent.run_now','agent.item_action','agent.webhook_token_created')
          or p_action like 'ai.assistant\_%') then
    raise exception 'unsupported event %', p_action;
  end if;
  return public.audit_write(p_org, p_action, p_entity, p_entity_id, p_details);
end $$;

-- ---------- permissions ----------
insert into public.permissions (key, module, label, description, sort) values
 ('agent.view','Import agent','View import agent','See sources, rules, runs and the agent inbox',180),
 ('agent.manage','Import agent','Manage import agent','Add sources and credentials, write rules, run the agent now, act on inbox items',181)
on conflict (key) do nothing;

-- Org Admin only by default (sources hold mailbox / server credentials). New organisations: Org Admin already receives every permission.
insert into public.role_permissions (role_id, org_id, permission_key)
select r.id, r.org_id, p.key
from public.roles r
cross join (values ('agent.view'),('agent.manage')) as p(key)
where r.name = 'Org Admin'
on conflict do nothing;

-- ---------- sources ----------
create table public.agent_sources (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  type text not null check (type in ('imap','sftp','gdrive','webhook')),
  config jsonb not null default '{}'::jsonb,           -- host, port, folder, mailbox …: never a password or key
  enabled boolean not null default false,
  interval_minutes int not null default 60 check (interval_minutes between 5 and 1440),
  max_files_per_run int not null default 10 check (max_files_per_run between 1 and 50),
  ai_fallback boolean not null default false,          -- when no rule matches, let the AI propose distributor / type / period (staged for review only)
  next_run_at timestamptz,
  last_run_at timestamptz,
  last_status text,
  last_error text,
  created_at timestamptz not null default now(),
  unique (org_id, id), unique (org_id, name)
);
create index agent_sources_due on public.agent_sources (next_run_at) where enabled;

-- Credentials are encrypted by the application (AES-256-GCM) and are readable only with the service key: no grants, no policies.
create table public.agent_source_secrets (
  source_id uuid primary key,
  org_id uuid not null,
  secret_encrypted text,
  webhook_token_hash text unique,
  updated_at timestamptz not null default now(),
  foreign key (org_id, source_id) references public.agent_sources(org_id, id) on delete cascade
);
alter table public.agent_source_secrets enable row level security;

-- ---------- rules ----------
create table public.agent_rules (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  source_id uuid not null,
  name text not null check (length(name) between 1 and 80),
  priority int not null default 100,
  enabled boolean not null default true,
  match_sender text,                                   -- patterns: * wildcard, | for alternatives, case-insensitive; empty = anything
  match_subject text,
  match_filename text,
  match_folder text,
  distributor_id uuid not null,
  kind text not null default 'invoice' check (kind in ('invoice','stock_sale')),
  value_basis text not null default 'ptr' check (value_basis in ('ptr','nrv','statement')),
  period_mode text not null default 'previous_month'
    check (period_mode in ('previous_month','current_month','from_filename','from_content','from_received_month')),
  autonomy text not null default 'stage' check (autonomy in ('stage','read','extract')),
  allow_ai boolean not null default false,             -- may the AI read a PDF that the direct reader cannot prove
  created_at timestamptz not null default now(),
  foreign key (org_id, source_id) references public.agent_sources(org_id, id) on delete cascade,
  foreign key (org_id, distributor_id) references public.distributors(org_id, id),
  unique (org_id, id)
);
create index agent_rules_source on public.agent_rules (org_id, source_id, priority);

-- ---------- runs and inbox ----------
create table public.agent_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  source_id uuid not null,
  trigger text not null check (trigger in ('schedule','manual','webhook')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running' check (status in ('running','ok','partial','failed')),
  found int not null default 0,
  staged int not null default 0,
  extracted int not null default 0,
  needs_review int not null default 0,
  duplicates int not null default 0,
  skipped int not null default 0,
  failed int not null default 0,
  error text,
  foreign key (org_id, source_id) references public.agent_sources(org_id, id) on delete cascade,
  unique (org_id, id)
);
create unique index agent_runs_one_running on public.agent_runs (source_id) where status = 'running';
create index agent_runs_recent on public.agent_runs (org_id, source_id, started_at desc);

create table public.agent_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  source_id uuid not null,
  run_id uuid,
  external_id text not null,                           -- what makes the same remote file recognisable next time
  filename text not null,
  size_bytes bigint,
  sha256 text,
  sender text,
  subject text,
  received_at timestamptz,
  rule_id uuid,
  statement_file_id uuid,
  status text not null default 'new'
    check (status in ('new','staged','read','extracted','needs_review','duplicate','skipped','failed','dismissed')),
  reason text,
  attempts int not null default 0,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (org_id, source_id) references public.agent_sources(org_id, id) on delete cascade,
  foreign key (org_id, statement_file_id) references public.statement_files(org_id, id) on delete set null (statement_file_id),
  unique (org_id, source_id, external_id)
);
create index agent_items_inbox on public.agent_items (org_id, status, created_at desc);

-- ---------- row level security ----------
alter table public.agent_sources enable row level security;
alter table public.agent_rules enable row level security;
alter table public.agent_runs enable row level security;
alter table public.agent_items enable row level security;
grant select, insert, update, delete on public.agent_sources, public.agent_rules to authenticated;
grant select on public.agent_runs to authenticated;
grant select, update on public.agent_items to authenticated;

create policy agent_sources_select on public.agent_sources for select to authenticated using (public.has_permission(org_id, 'agent.view'));
create policy agent_sources_insert on public.agent_sources for insert to authenticated with check (public.has_permission(org_id, 'agent.manage'));
create policy agent_sources_update on public.agent_sources for update to authenticated
  using (public.has_permission(org_id, 'agent.manage')) with check (public.has_permission(org_id, 'agent.manage'));
create policy agent_sources_delete on public.agent_sources for delete to authenticated using (public.has_permission(org_id, 'agent.manage'));

create policy agent_rules_select on public.agent_rules for select to authenticated using (public.has_permission(org_id, 'agent.view'));
create policy agent_rules_insert on public.agent_rules for insert to authenticated with check (public.has_permission(org_id, 'agent.manage'));
create policy agent_rules_update on public.agent_rules for update to authenticated
  using (public.has_permission(org_id, 'agent.manage')) with check (public.has_permission(org_id, 'agent.manage'));
create policy agent_rules_delete on public.agent_rules for delete to authenticated using (public.has_permission(org_id, 'agent.manage'));

create policy agent_runs_select on public.agent_runs for select to authenticated using (public.has_permission(org_id, 'agent.view'));
create policy agent_items_select on public.agent_items for select to authenticated using (public.has_permission(org_id, 'agent.view'));
create policy agent_items_update on public.agent_items for update to authenticated
  using (public.has_permission(org_id, 'agent.manage')) with check (public.has_permission(org_id, 'agent.manage'));
-- runs and items are written only by the agent itself (service key)

create trigger agent_sources_org_fixed before update on public.agent_sources for each row execute function public.forbid_org_change();
create trigger agent_rules_org_fixed before update on public.agent_rules for each row execute function public.forbid_org_change();
create trigger agent_items_org_fixed before update on public.agent_items for each row execute function public.forbid_org_change();
create trigger agent_sources_zz_audit after insert or update or delete on public.agent_sources for each row execute function public.audit_row_change();
create trigger agent_rules_zz_audit after insert or update or delete on public.agent_rules for each row execute function public.audit_row_change();
