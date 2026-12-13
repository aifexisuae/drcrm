-- Statement read log: a permanent, append-only story of every upload and read.
-- It keeps plain snapshots (file name, fingerprint, distributor name, person) and no link to the file,
-- so the story is still there after a statement is cleared or deleted.

create table if not exists public.statement_read_log (
  id               bigint generated always as identity primary key,
  org_id           uuid not null references public.organizations(id) on delete cascade,
  at               timestamptz not null default now(),
  event            text not null check (event in ('uploaded','duplicate','read','read_failed','extracted','extract_failed','cleared','deleted')),
  file_id          uuid,
  sha256           text,
  filename         text not null,
  distributor_id   uuid,
  distributor_name text,
  period_start     date,
  period_end       date,
  actor_id         uuid,
  actor_name       text,
  method           text,
  model            text,
  details          jsonb not null default '{}'::jsonb
);
create index if not exists statement_read_log_sha on public.statement_read_log (org_id, sha256, at desc);
create index if not exists statement_read_log_time on public.statement_read_log (org_id, at desc);
create index if not exists statement_read_log_file on public.statement_read_log (org_id, file_id);

alter table public.statement_read_log enable row level security;
revoke all on public.statement_read_log from anon, authenticated;
grant select on public.statement_read_log to authenticated;
create policy statement_read_log_select on public.statement_read_log for select to authenticated
  using (public.has_permission(org_id, 'audit.view'));
-- written only by the application (service role); never edited
create or replace function public.statement_read_log_no_update() returns trigger language plpgsql as $$
begin raise exception 'statement_read_log is append-only' using errcode = '42501'; end $$;
drop trigger if exists statement_read_log_no_update on public.statement_read_log;
create trigger statement_read_log_no_update before update on public.statement_read_log
for each row execute function public.statement_read_log_no_update();

-- Start the story with what already exists: each current statement's upload and each finished import.
insert into public.statement_read_log (org_id, at, event, file_id, sha256, filename, distributor_id, distributor_name, period_start, period_end, actor_id, details)
select f.org_id, f.created_at, 'uploaded', f.id, f.sha256, f.filename, f.distributor_id, d.name, f.period_start, f.period_end, f.uploaded_by, jsonb_build_object('backfilled', true)
from public.statement_files f
left join public.distributors d on d.id = f.distributor_id and d.org_id = f.org_id
where not exists (select 1 from public.statement_read_log l where l.file_id = f.id);

insert into public.statement_read_log (org_id, at, event, file_id, sha256, filename, distributor_id, distributor_name, period_start, period_end, actor_id, details)
select a.org_id, coalesce(a.finished_at, a.started_at), 'extracted', f.id, f.sha256, f.filename, f.distributor_id, d.name, f.period_start, f.period_end, a.triggered_by,
       jsonb_build_object('backfilled', true, 'rows', a.rows_published, 'exceptions', a.exceptions_published) || coalesce(a.counts, '{}'::jsonb)
from public.statement_attempts a
join public.statement_files f on f.org_id = a.org_id and f.id = a.file_id
left join public.distributors d on d.id = f.distributor_id and d.org_id = f.org_id
where a.status = 'succeeded'
  and not exists (select 1 from public.statement_read_log l where l.file_id = f.id and l.event = 'extracted' and l.at = coalesce(a.finished_at, a.started_at));
