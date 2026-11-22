-- Learned statement layouts: how a distributor's statement is laid out, as patterns that plain code can run (no AI at read time).
-- A layout is learned once by the AI (or written by a person), proved on the real file, and then reused every month.
create table public.statement_layouts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  distributor_id uuid,
  name text not null check (length(name) between 1 and 80),
  profile jsonb not null,
  origin text not null default 'ai' check (origin in ('ai','manual')),
  status text not null default 'active' check (status in ('active','retired')),
  times_used int not null default 0,
  last_used_at timestamptz,
  last_proof text,
  created_at timestamptz not null default now(),
  foreign key (org_id, distributor_id) references public.distributors(org_id, id) on delete set null (distributor_id),
  unique (org_id, id)
);
create index statement_layouts_lookup on public.statement_layouts (org_id, status, distributor_id, last_used_at desc);

alter table public.statement_layouts enable row level security;
grant select, update, delete on public.statement_layouts to authenticated;
create policy statement_layouts_select on public.statement_layouts for select to authenticated using (public.has_permission(org_id, 'agent.view'));
create policy statement_layouts_update on public.statement_layouts for update to authenticated
  using (public.has_permission(org_id, 'agent.manage')) with check (public.has_permission(org_id, 'agent.manage'));
create policy statement_layouts_delete on public.statement_layouts for delete to authenticated using (public.has_permission(org_id, 'agent.manage'));
-- layouts are created by the reader itself (service key), never typed in by a browser session

create trigger statement_layouts_org_fixed before update on public.statement_layouts for each row execute function public.forbid_org_change();
create trigger statement_layouts_zz_audit after insert or update or delete on public.statement_layouts for each row execute function public.audit_row_change();
