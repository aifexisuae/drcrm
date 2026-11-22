-- Match review decisions: what a person decided for each product / chemist on a statement, kept as a draft until they apply it.
-- Saving a draft changes nothing in the master data. Applying the accepted rows writes the aliases and distributor codes.
create table public.statement_match_decisions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  file_id uuid not null,
  kind text not null check (kind in ('product','chemist')),
  key text not null check (length(key) between 1 and 400),
  label text not null default '',
  target_id uuid,
  decision text not null default 'pending' check (decision in ('pending','accepted','rejected','applied')),
  decided_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  foreign key (org_id, file_id) references public.statement_files(org_id, id) on delete cascade,
  unique (org_id, file_id, kind, key)
);
create index statement_match_decisions_file on public.statement_match_decisions (org_id, file_id);

alter table public.statement_match_decisions enable row level security;
grant select, insert, update, delete on public.statement_match_decisions to authenticated;
create policy smd_select on public.statement_match_decisions for select to authenticated using (public.has_permission(org_id, 'statements.view'));
create policy smd_insert on public.statement_match_decisions for insert to authenticated with check (public.has_permission(org_id, 'statements.upload'));
create policy smd_update on public.statement_match_decisions for update to authenticated
  using (public.has_permission(org_id, 'statements.upload')) with check (public.has_permission(org_id, 'statements.upload'));
create policy smd_delete on public.statement_match_decisions for delete to authenticated using (public.has_permission(org_id, 'statements.upload'));

create trigger smd_org_fixed before update on public.statement_match_decisions for each row execute function public.forbid_org_change();
create trigger smd_zz_audit after insert or update or delete on public.statement_match_decisions for each row execute function public.audit_row_change();
