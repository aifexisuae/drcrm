-- Stage 3a of the AI agents: Statement Follow-up drafts. The agent only ever DRAFTS a message; nothing is sent from the system (sending is a later, separately approved stage).
-- One open draft per statement and kind, and no new draft while a recent one exists, so a repeated trigger cannot pile up duplicates.
-- Nothing here changes an existing table. Run migrations 1 to 38 first.

create table public.followup_drafts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  expected_id uuid not null references public.expected_statements(id) on delete cascade,
  distributor_id uuid not null,
  case_id uuid,
  kind text not null check (kind in ('missing','wrong_period','failed_import','corrected_copy')),
  subject text not null check (length(subject) between 3 and 200),
  body text not null check (length(body) between 10 and 3000),
  evidence jsonb not null default '[]'::jsonb,                 -- what the agent checked before drafting (files, intake items, earlier reminders)
  status text not null default 'draft' check (status in ('draft','approved','rejected','superseded')),
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (org_id, distributor_id) references public.distributors(org_id, id) on delete cascade
);
create unique index followup_drafts_open_uq on public.followup_drafts (org_id, expected_id, kind) where status = 'draft';
create index followup_drafts_org on public.followup_drafts (org_id, status, created_at desc);

alter table public.followup_drafts enable row level security;
revoke all on public.followup_drafts from anon, authenticated;
grant select on public.followup_drafts to authenticated;
create policy followup_drafts_select on public.followup_drafts for select to authenticated using (public.has_permission(org_id, 'statements.view'));
create trigger followup_drafts_org_fixed before update on public.followup_drafts for each row execute function public.forbid_org_change();
create trigger followup_drafts_zz_audit after insert or update on public.followup_drafts for each row execute function public.audit_row_change();

-- The agent saves a draft (service role only). Returns null when nothing should be drafted: the statement is exempt or has arrived,
-- a draft of this kind is already waiting, or one was made in the last 3 days.
create or replace function public.followup_draft_create(p_org uuid, p_expected uuid, p_case uuid, p_kind text, p_subject text, p_body text, p_evidence jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare e record; v uuid;
begin
  select * into e from public.expected_statement_status where id = p_expected and org_id = p_org;
  if not found then raise exception 'Expected statement not found.' using errcode = 'P0002'; end if;
  if e.state not in ('awaiting','overdue','failed') then return null; end if;
  if exists (select 1 from public.followup_drafts where org_id = p_org and expected_id = p_expected and (status = 'draft' and kind = p_kind or created_at > now() - interval '3 days')) then return null; end if;
  insert into public.followup_drafts (org_id, expected_id, distributor_id, case_id, kind, subject, body, evidence)
  values (p_org, p_expected, e.distributor_id, p_case, p_kind, p_subject, p_body, coalesce(p_evidence, '[]'::jsonb)) returning id into v;
  return v;
end $$;

-- A person approves or rejects a draft. Approving does NOT send anything: it marks the text as ready for them to send themselves.
create or replace function public.followup_draft_decide(p_org uuid, p_draft uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.has_permission(p_org, 'statements.upload') then raise exception 'permission denied: statements.upload' using errcode = '42501'; end if;
  if p_status not in ('approved','rejected') then raise exception 'status must be approved or rejected' using errcode = '22023'; end if;
  update public.followup_drafts set status = p_status, decided_by = auth.uid(), decided_at = now() where id = p_draft and org_id = p_org and status = 'draft';
  get diagnostics n = row_count;
  if n = 0 then raise exception 'That draft was already decided or was not found.' using errcode = 'P0002'; end if;
end $$;

revoke execute on function public.followup_draft_create(uuid,uuid,uuid,text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.followup_draft_create(uuid,uuid,uuid,text,text,text,jsonb) to service_role;
revoke execute on function public.followup_draft_decide(uuid,uuid,text) from public, anon;
grant execute on function public.followup_draft_decide(uuid,uuid,text) to authenticated;
