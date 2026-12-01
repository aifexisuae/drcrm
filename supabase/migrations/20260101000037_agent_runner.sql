-- Autonomous agents, stage 1: the shared runner's tables. Nothing here changes an existing table or function.
-- An agent works on a CASE (a goal about one subject). Each tool call is a STEP; anything with a side effect is an ACTION that is claimed once
-- (idempotency key) so a replay or a double trigger cannot repeat it. Agents are off by default and start in preview mode (they propose, nothing is written or sent).
-- Run migrations 1 to 36 first.

insert into public.permissions (key, module, label, description, sort) values
 ('agents.view','AI agents','View AI agents','See agent settings, cases, evidence and what each agent proposed',190),
 ('agents.manage','AI agents','Manage AI agents','Switch agents on or off, choose preview or live, set the limits, reply to an agent',191)
on conflict (key) do nothing;
insert into public.role_permissions (role_id, org_id, permission_key)
select r.id, r.org_id, p.key from public.roles r cross join (values ('agents.view'),('agents.manage')) as p(key)
where r.name = 'Org Admin' on conflict do nothing;

create table public.agent_settings (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  agent text not null check (agent ~ '^[a-z][a-z_]{2,39}$'),
  enabled boolean not null default false,
  mode text not null default 'preview' check (mode in ('preview','live')),
  max_steps int not null default 6 check (max_steps between 1 and 25),            -- tool calls in one run
  max_tokens int not null default 20000 check (max_tokens between 1000 and 200000), -- approximate model tokens in one run
  max_seconds int not null default 120 check (max_seconds between 10 and 280),    -- elapsed time of one run
  max_followups int not null default 3 check (max_followups between 0 and 20),    -- questions / waits per case before it goes to a person
  owner_user_id uuid references auth.users(id) on delete set null,                 -- where an exhausted or stuck case goes
  updated_at timestamptz not null default now(),
  unique (org_id, agent)
);

create table public.agent_cases (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  agent text not null check (agent ~ '^[a-z][a-z_]{2,39}$'),
  subject_type text not null check (length(subject_type) between 1 and 40),
  subject_id text not null check (length(subject_id) between 1 and 80),
  goal text not null check (length(goal) between 1 and 500),
  status text not null default 'open' check (status in ('open','running','awaiting_evidence','awaiting_approval','escalated','resolved')),
  outcome text,                                   -- why the case is in this state, in plain words (never hidden reasoning)
  next_action text,
  awaiting_event text,                            -- what resumes it: reviewer_reply, file_received, deadline ...
  next_event_at timestamptz,                      -- when to look again (null = only when an event arrives)
  state jsonb not null default '{}'::jsonb,       -- durable working state the agent resumes from
  evidence jsonb not null default '[]'::jsonb,    -- references to the records the agent relied on
  owner_user_id uuid references auth.users(id) on delete set null,
  opened_by uuid references auth.users(id) on delete set null,   -- null = opened by the system
  idempotency_key text not null check (length(idempotency_key) between 1 and 200),
  followups int not null default 0,
  steps_total int not null default 0,
  tokens_total int not null default 0,
  claimed_by text,
  claimed_until timestamptz,
  version int not null default 1,
  opened_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz,
  unique (org_id, agent, idempotency_key),
  unique (org_id, id)
);
create index agent_cases_org on public.agent_cases (org_id, agent, status, updated_at desc);
create index agent_cases_due on public.agent_cases (next_event_at) where status in ('open','awaiting_evidence','running');

create table public.agent_steps (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  case_id uuid not null,
  run_id uuid not null,
  seq int not null,
  kind text not null check (kind in ('tool','finish','wait','ask','escalate','error')),
  tool text,
  args jsonb,
  ok boolean not null default true,
  summary text not null default '',               -- what happened, for the case card and the audit trail
  result jsonb,                                   -- what the tool returned (size-limited by the runner)
  tokens int not null default 0,
  ms int not null default 0,
  created_at timestamptz not null default now(),
  foreign key (org_id, case_id) references public.agent_cases(org_id, id) on delete cascade,
  unique (case_id, seq)
);
create index agent_steps_case on public.agent_steps (org_id, case_id, seq);

create table public.agent_actions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  case_id uuid not null,
  tool text not null,
  args jsonb not null default '{}'::jsonb,
  idempotency_key text not null check (length(idempotency_key) between 1 and 200),
  status text not null default 'claimed' check (status in ('proposed','claimed','applied','failed','blocked')),
  reason text,
  result jsonb,
  created_at timestamptz not null default now(),
  applied_at timestamptz,
  foreign key (org_id, case_id) references public.agent_cases(org_id, id) on delete cascade,
  unique (org_id, idempotency_key)
);
create index agent_actions_case on public.agent_actions (org_id, case_id, created_at desc);

-- Reading: people with agents.view. Writing: only through the functions below (the service role runs the agents).
alter table public.agent_settings enable row level security;
alter table public.agent_cases enable row level security;
alter table public.agent_steps enable row level security;
alter table public.agent_actions enable row level security;
revoke all on public.agent_settings, public.agent_cases, public.agent_steps, public.agent_actions from anon, authenticated;
grant select on public.agent_settings, public.agent_cases, public.agent_steps, public.agent_actions to authenticated;
create policy agent_settings_select on public.agent_settings for select to authenticated using (public.has_permission(org_id, 'agents.view'));
create policy agent_cases_select on public.agent_cases for select to authenticated using (public.has_permission(org_id, 'agents.view'));
create policy agent_steps_select on public.agent_steps for select to authenticated using (public.has_permission(org_id, 'agents.view'));
create policy agent_actions_select on public.agent_actions for select to authenticated using (public.has_permission(org_id, 'agents.view'));
create trigger agent_settings_zz_audit after insert or update or delete on public.agent_settings for each row execute function public.audit_row_change();
create trigger agent_cases_zz_audit after insert or update on public.agent_cases for each row execute function public.audit_row_change();
create trigger agent_actions_zz_audit after insert or update on public.agent_actions for each row execute function public.audit_row_change();

-- ---------------------------------------------------------------- settings (people)
create or replace function public.save_agent_settings(
  p_org uuid, p_agent text, p_enabled boolean, p_mode text, p_max_steps int, p_max_tokens int, p_max_seconds int, p_max_followups int, p_owner uuid
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not public.has_permission(p_org, 'agents.manage') then raise exception 'You do not have permission to change AI agent settings.' using errcode = '42501'; end if;
  if p_owner is not null and not exists (select 1 from public.memberships where org_id = p_org and user_id = p_owner and status = 'active') then
    raise exception 'The owner must be an active member of this organisation.';
  end if;
  insert into public.agent_settings (org_id, agent, enabled, mode, max_steps, max_tokens, max_seconds, max_followups, owner_user_id)
  values (p_org, p_agent, coalesce(p_enabled, false), coalesce(p_mode, 'preview'), coalesce(p_max_steps, 6), coalesce(p_max_tokens, 20000), coalesce(p_max_seconds, 120), coalesce(p_max_followups, 3), p_owner)
  on conflict (org_id, agent) do update set enabled = excluded.enabled, mode = excluded.mode, max_steps = excluded.max_steps, max_tokens = excluded.max_tokens,
    max_seconds = excluded.max_seconds, max_followups = excluded.max_followups, owner_user_id = excluded.owner_user_id, updated_at = now()
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function public.save_agent_settings(uuid,text,boolean,text,int,int,int,int,uuid) from public, anon;
grant execute on function public.save_agent_settings(uuid,text,boolean,text,int,int,int,int,uuid) to authenticated;

-- A person answers an agent (a reviewer reply). Appends it as evidence and puts the case back in the queue.
create or replace function public.agent_reply(p_org uuid, p_case uuid, p_reply text) returns void language plpgsql security definer set search_path = public as $$
declare c public.agent_cases%rowtype;
begin
  if not public.has_permission(p_org, 'agents.manage') then raise exception 'You do not have permission to answer an AI agent.' using errcode = '42501'; end if;
  select * into c from public.agent_cases where id = p_case and org_id = p_org for update;
  if not found then raise exception 'Case not found.' using errcode = 'P0002'; end if;
  if c.status = 'resolved' then raise exception 'This case is already resolved.'; end if;
  if p_reply is null or length(btrim(p_reply)) = 0 or length(p_reply) > 2000 then raise exception 'Write a reply of up to 2000 characters.'; end if;
  update public.agent_cases set status = 'open', next_event_at = now(), awaiting_event = null, closed_at = null, version = version + 1, updated_at = now(),
    evidence = evidence || jsonb_build_array(jsonb_build_object('type', 'reviewer_reply', 'by', (select auth.uid()), 'at', now(), 'text', btrim(p_reply)))
  where id = p_case;
end $$;
revoke execute on function public.agent_reply(uuid,uuid,text) from public, anon;
grant execute on function public.agent_reply(uuid,uuid,text) to authenticated;

-- ---------------------------------------------------------------- runner (service role only)
-- Opens a case, or returns the existing one for the same key. Returns null when the agent is not enabled for the organisation.
create or replace function public.agent_open_case(p_org uuid, p_agent text, p_subject_type text, p_subject_id text, p_goal text, p_key text, p_user uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s public.agent_settings%rowtype; v_id uuid; v_new boolean := true;
begin
  select * into s from public.agent_settings where org_id = p_org and agent = p_agent;
  if not found or not s.enabled then return null; end if;
  insert into public.agent_cases (org_id, agent, subject_type, subject_id, goal, idempotency_key, opened_by, owner_user_id, next_event_at)
  values (p_org, p_agent, p_subject_type, p_subject_id, p_goal, p_key, p_user, s.owner_user_id, now())
  on conflict (org_id, agent, idempotency_key) do nothing returning id into v_id;
  if v_id is null then v_new := false; select id into v_id from public.agent_cases where org_id = p_org and agent = p_agent and idempotency_key = p_key; end if;
  return jsonb_build_object('id', v_id, 'created', v_new);
end $$;

-- Takes the case for one worker for a lease period. False when someone else holds a live lease or the case is resolved. Safe to call from several workers at once.
create or replace function public.agent_claim_case(p_case uuid, p_worker text, p_lease_seconds int default 150) returns boolean
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.agent_cases set status = 'running', claimed_by = p_worker, claimed_until = now() + make_interval(secs => greatest(10, least(p_lease_seconds, 600))), version = version + 1, updated_at = now()
  where id = p_case and status <> 'resolved' and (claimed_until is null or claimed_until < now() or claimed_by = p_worker);
  get diagnostics n = row_count;
  return n = 1;
end $$;

-- Ends a run: records the status the case is now in and releases the claim (only for the worker that holds it).
create or replace function public.agent_release_case(
  p_case uuid, p_worker text, p_status text, p_outcome text, p_next_action text, p_awaiting_event text, p_next_event_at timestamptz,
  p_state jsonb, p_evidence jsonb, p_steps int, p_tokens int, p_followups int
) returns boolean language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if p_status not in ('open','awaiting_evidence','awaiting_approval','escalated','resolved') then raise exception 'invalid status %', p_status; end if;
  update public.agent_cases set status = p_status, outcome = left(p_outcome, 1000), next_action = left(p_next_action, 500), awaiting_event = p_awaiting_event, next_event_at = p_next_event_at,
    state = coalesce(p_state, state), evidence = coalesce(p_evidence, evidence), steps_total = steps_total + coalesce(p_steps, 0), tokens_total = tokens_total + coalesce(p_tokens, 0),
    followups = coalesce(p_followups, followups), claimed_by = null, claimed_until = null, version = version + 1, updated_at = now(),
    closed_at = case when p_status = 'resolved' then now() else null end
  where id = p_case and claimed_by = p_worker;
  get diagnostics n = row_count;
  return n = 1;
end $$;

-- Claims an action once. Returns the existing action when the key was used before, so the caller can return its result instead of repeating the side effect.
create or replace function public.agent_claim_action(p_org uuid, p_case uuid, p_tool text, p_args jsonb, p_key text, p_status text default 'claimed')
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid; a public.agent_actions%rowtype;
begin
  if not exists (select 1 from public.agent_cases where id = p_case and org_id = p_org) then raise exception 'Case not found.' using errcode = 'P0002'; end if;
  insert into public.agent_actions (org_id, case_id, tool, args, idempotency_key, status) values (p_org, p_case, p_tool, coalesce(p_args, '{}'::jsonb), p_key, p_status)
  on conflict (org_id, idempotency_key) do nothing returning id into v_id;
  select * into a from public.agent_actions where org_id = p_org and idempotency_key = p_key;
  if a.case_id <> p_case then raise exception 'That action key belongs to another case.' using errcode = '42501'; end if;
  return jsonb_build_object('id', a.id, 'fresh', v_id is not null, 'status', a.status, 'result', a.result);
end $$;

-- Cases to work on now: due by time, or interrupted (a run that stopped without releasing, so its lease ran out).
create or replace function public.agent_due_cases(p_limit int default 10) returns table(case_id uuid, org_id uuid, agent text)
language sql security definer set search_path = public as $$
  select c.id, c.org_id, c.agent from public.agent_cases c
  join public.agent_settings s on s.org_id = c.org_id and s.agent = c.agent and s.enabled
  where c.status in ('open','awaiting_evidence','running') and c.next_event_at is not null and c.next_event_at <= now()
    and (c.claimed_until is null or c.claimed_until < now())
  order by c.next_event_at limit greatest(1, least(p_limit, 50));
$$;

revoke execute on function public.agent_open_case(uuid,text,text,text,text,text,uuid), public.agent_claim_case(uuid,text,int),
  public.agent_release_case(uuid,text,text,text,text,text,timestamptz,jsonb,jsonb,int,int,int), public.agent_claim_action(uuid,uuid,text,jsonb,text,text),
  public.agent_due_cases(int) from public, anon, authenticated;
grant execute on function public.agent_open_case(uuid,text,text,text,text,text,uuid), public.agent_claim_case(uuid,text,int),
  public.agent_release_case(uuid,text,text,text,text,text,timestamptz,jsonb,jsonb,int,int,int), public.agent_claim_action(uuid,uuid,text,jsonb,text,text),
  public.agent_due_cases(int) to service_role;
