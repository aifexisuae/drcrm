-- Live process view of the import agent: one row each time a file enters or leaves a stage (receive, rule, ai, store, read, extract, match, result).
-- Written only by the agent (service key). People with agent.view can read it; the screen polls it while a file is being handled.
create table public.agent_item_events (
  id bigint generated always as identity primary key,
  org_id uuid not null,
  source_id uuid not null,
  item_id uuid not null references public.agent_items(id) on delete cascade,
  stage text not null check (stage in ('receive','rule','ai','store','read','extract','match','result')),
  state text not null check (state in ('running','ok','skip','warn','fail')),
  message text,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  foreign key (org_id, source_id) references public.agent_sources(org_id, id) on delete cascade
);
create index agent_item_events_item on public.agent_item_events (item_id, id);
create index agent_item_events_age on public.agent_item_events (created_at);

alter table public.agent_item_events enable row level security;
grant select on public.agent_item_events to authenticated;
create policy agent_item_events_select on public.agent_item_events for select to authenticated using (public.has_permission(org_id, 'agent.view'));
