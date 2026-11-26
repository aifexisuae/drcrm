-- 1. "My defaults": what a person's own uploads from their computer map to, by file name (per user, per organisation).
-- 2. Filing: where a statement file sits once it has been handled (incoming, processed, review), and the new 'move' stage of the live process view.
-- 3. A source type 'local' that carries uploads made by people through the agent (never polled, never shown in the sources list).

alter table public.agent_sources drop constraint if exists agent_sources_type_check;
alter table public.agent_sources add constraint agent_sources_type_check check (type in ('imap','sftp','gdrive','webhook','local'));

alter table public.agent_item_events drop constraint if exists agent_item_events_stage_check;
alter table public.agent_item_events add constraint agent_item_events_stage_check
  check (stage in ('receive','rule','ai','store','read','extract','match','move','result'));

alter table public.statement_files add column if not exists filed text not null default 'incoming' check (filed in ('incoming','processed','review'));
alter table public.statement_files add column if not exists filed_at timestamptz;

create table public.user_upload_defaults (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  pattern text not null check (length(pattern) between 1 and 120 and btrim(pattern) not in ('*','')),   -- * wildcard, | for alternatives, as in agent rules
  distributor_id uuid not null,
  kind text not null default 'invoice' check (kind in ('invoice','stock_sale')),
  value_basis text not null default 'ptr' check (value_basis in ('ptr','nrv','statement')),
  period_mode text not null default 'from_filename' check (period_mode in ('previous_month','current_month','from_filename','from_content','from_received_month')),
  autonomy text not null default 'stage' check (autonomy in ('stage','read','extract')),
  allow_ai boolean not null default false,
  position int not null default 100,
  created_at timestamptz not null default now(),
  foreign key (org_id, distributor_id) references public.distributors(org_id, id),
  unique (org_id, user_id, pattern)
);
create index user_upload_defaults_mine on public.user_upload_defaults (org_id, user_id, position);

alter table public.user_upload_defaults enable row level security;
grant select, insert, update, delete on public.user_upload_defaults to authenticated;
-- Private to the person: nobody else sees or changes them, administrators included.
create policy user_upload_defaults_select on public.user_upload_defaults for select to authenticated
  using (user_id = auth.uid() and public.has_permission(org_id, 'statements.upload'));
create policy user_upload_defaults_insert on public.user_upload_defaults for insert to authenticated
  with check (user_id = auth.uid() and public.has_permission(org_id, 'statements.upload'));
create policy user_upload_defaults_update on public.user_upload_defaults for update to authenticated
  using (user_id = auth.uid() and public.has_permission(org_id, 'statements.upload'))
  with check (user_id = auth.uid() and public.has_permission(org_id, 'statements.upload'));
create policy user_upload_defaults_delete on public.user_upload_defaults for delete to authenticated
  using (user_id = auth.uid() and public.has_permission(org_id, 'statements.upload'));
create trigger user_upload_defaults_org_fixed before update on public.user_upload_defaults for each row execute function public.forbid_org_change();
