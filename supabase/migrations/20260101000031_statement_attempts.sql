-- Statement processing attempts: one consistent result, safe retries, no duplicate work.
--
-- An extraction writes into holding tables (statement_lines_stage / match_exceptions_stage) under an attempt id. Nothing is visible
-- to people until publish_statement_attempt() moves the rows, the review items, any learned product alias and the final statement
-- status into place in ONE transaction. A failure at any earlier point leaves only invisible holding rows, which are removed.
-- Only one attempt per file can be "processing" at a time (partial unique index), so two simultaneous submissions give one result.
-- All write functions are for the server (service role) only.

alter table public.statement_files drop constraint if exists statement_files_status_check;
alter table public.statement_files add constraint statement_files_status_check
  check (status in ('uploaded','processing','extracted','needs_review','failed'));
alter table public.statement_files add column if not exists last_attempt_id uuid;

create table public.statement_attempts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  file_id uuid not null,
  -- where the work came from: a person on the statement screen, an upload, the agent (schedule/connector), a webhook receipt
  source text not null check (source in ('manual','upload','agent','webhook','schedule','retry','reprocess')),
  -- 'new' = first attempt on this receipt (file); 'retry' = a later attempt on the same receipt, which reuses the stored file
  kind text not null default 'new' check (kind in ('new','retry')),
  triggered_by uuid references auth.users(id),
  trigger_label text,
  status text not null default 'processing' check (status in ('processing','succeeded','failed','abandoned')),
  started_at timestamptz not null default now(),
  heartbeat_at timestamptz not null default now(),
  finished_at timestamptz,
  rows_published int,
  exceptions_published int,
  counts jsonb not null default '{}'::jsonb,
  error text,
  params jsonb not null default '{}'::jsonb,   -- the column choices used, so a retry repeats exactly this extraction (no secrets)
  foreign key (org_id, file_id) references public.statement_files(org_id, id) on delete cascade,
  unique (org_id, id)
);
create unique index statement_attempts_one_active on public.statement_attempts (file_id) where status = 'processing';
create index statement_attempts_file on public.statement_attempts (org_id, file_id, started_at desc);

-- Holding tables: same columns and defaults as the real ones, none of the constraints, plus the attempt they belong to.
-- If a column is added to statement_lines or match_exceptions, add it here too (a test compares the column lists).
create table public.statement_lines_stage (like public.statement_lines including defaults, attempt_id uuid not null);
create table public.match_exceptions_stage (like public.match_exceptions including defaults, attempt_id uuid not null);
create index statement_lines_stage_attempt on public.statement_lines_stage (attempt_id);
create index match_exceptions_stage_attempt on public.match_exceptions_stage (attempt_id);

alter table public.statement_attempts enable row level security;
alter table public.statement_lines_stage enable row level security;
alter table public.match_exceptions_stage enable row level security;
revoke all on public.statement_attempts, public.statement_lines_stage, public.match_exceptions_stage from anon, authenticated;
grant select on public.statement_attempts to authenticated;
create policy statement_attempts_select on public.statement_attempts for select to authenticated
  using (public.has_permission(org_id, 'statements.view'));
-- the holding tables have no policy at all: people never see them

-- ---------------------------------------------------------------- begin

-- Starts (or reports) the one active attempt for a file. Safe to call from several requests at once: the file row is locked first.
create or replace function public.begin_statement_attempt(
  p_org uuid, p_file uuid, p_source text, p_user uuid, p_label text, p_params jsonb
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  f public.statement_files%rowtype;
  a public.statement_attempts%rowtype;
  v_kind text;
begin
  select * into f from public.statement_files where id = p_file and org_id = p_org for update;
  if not found then raise exception 'Statement file not found' using errcode = 'P0002'; end if;

  perform public.reap_stale_statement_attempts(p_org, 10, p_file);
  select * into f from public.statement_files where id = p_file;

  if exists (select 1 from public.statement_lines where file_id = p_file and org_id = p_org) then
    select * into a from public.statement_attempts where id = f.last_attempt_id;
    return jsonb_build_object('state', 'already_done', 'attempt_id', f.last_attempt_id, 'finished_at', a.finished_at);
  end if;

  select * into a from public.statement_attempts where file_id = p_file and status = 'processing';
  if found then
    return jsonb_build_object('state', 'already_running', 'attempt_id', a.id, 'started_at', a.started_at, 'source', a.source);
  end if;

  v_kind := case when exists (select 1 from public.statement_attempts where file_id = p_file) then 'retry' else 'new' end;
  insert into public.statement_attempts (org_id, file_id, source, kind, triggered_by, trigger_label, params)
  values (p_org, p_file, p_source, v_kind, p_user, p_label, coalesce(p_params, '{}'::jsonb)) returning * into a;
  update public.statement_files set status = 'processing', error = null where id = p_file;
  return jsonb_build_object('state', 'started', 'attempt_id', a.id, 'kind', v_kind);
end $$;

create or replace function public.touch_statement_attempt(p_attempt uuid) returns void
language sql security definer set search_path = public as $$
  update public.statement_attempts set heartbeat_at = now() where id = p_attempt and status = 'processing';
$$;

-- ---------------------------------------------------------------- publish

-- Moves everything staged under the attempt into the real tables in one transaction, or changes nothing.
-- p_lines / p_exceptions are the counts the caller staged: if the holding tables do not hold exactly that many, nothing is published.
-- p_aliases: [{ "product_id": "...", "add": ["alias", ...] }] — learned product names, applied only together with the rows.
create or replace function public.publish_statement_attempt(
  p_attempt uuid, p_status text, p_lines int, p_exceptions int, p_note text, p_counts jsonb, p_aliases jsonb
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  a public.statement_attempts%rowtype;
  v_cols text;
  v_n int;
  v_x int;
  e jsonb;
begin
  if p_status not in ('extracted','needs_review') then raise exception 'Bad final status %', p_status; end if;
  select * into a from public.statement_attempts where id = p_attempt for update;
  if not found then raise exception 'Attempt not found' using errcode = 'P0002'; end if;
  if a.status = 'succeeded' then
    return jsonb_build_object('state', 'already_published', 'rows', a.rows_published, 'exceptions', a.exceptions_published);
  end if;
  if a.status <> 'processing' then raise exception 'This attempt is no longer active (%). Start the extraction again.', a.status using errcode = '55000'; end if;
  perform 1 from public.statement_files where id = a.file_id for update;
  if exists (select 1 from public.statement_lines where file_id = a.file_id and org_id = a.org_id) then
    raise exception 'This statement already has a published result.' using errcode = '55000';
  end if;

  select count(*) into v_n from public.statement_lines_stage where attempt_id = p_attempt and org_id = a.org_id;
  select count(*) into v_x from public.match_exceptions_stage where attempt_id = p_attempt and org_id = a.org_id;
  if v_n <> p_lines or v_x <> p_exceptions then
    raise exception 'Staged rows are incomplete (% of % lines, % of % review items). Nothing was published.', v_n, p_lines, v_x, p_exceptions using errcode = '55000';
  end if;

  select string_agg(quote_ident(attname), ',' order by attnum) into v_cols
    from pg_attribute where attrelid = 'public.statement_lines'::regclass and attnum > 0 and not attisdropped;
  execute format('insert into public.statement_lines (%1$s) select %1$s from public.statement_lines_stage where attempt_id = $1', v_cols) using p_attempt;
  select string_agg(quote_ident(attname), ',' order by attnum) into v_cols
    from pg_attribute where attrelid = 'public.match_exceptions'::regclass and attnum > 0 and not attisdropped;
  execute format('insert into public.match_exceptions (%1$s) select %1$s from public.match_exceptions_stage where attempt_id = $1', v_cols) using p_attempt;

  for e in select * from jsonb_array_elements(coalesce(p_aliases, '[]'::jsonb)) loop
    update public.products p
       set aliases = p.aliases || coalesce((select array_agg(distinct x) from jsonb_array_elements_text(e -> 'add') x where not (x = any(p.aliases))), '{}')
     where p.id = (e ->> 'product_id')::uuid and p.org_id = a.org_id;
  end loop;

  delete from public.statement_lines_stage where attempt_id = p_attempt;
  delete from public.match_exceptions_stage where attempt_id = p_attempt;
  update public.statement_files
     set status = p_status, row_count = p_lines, error = nullif(p_note, ''), last_attempt_id = p_attempt
   where id = a.file_id;
  update public.statement_attempts
     set status = 'succeeded', finished_at = now(), heartbeat_at = now(), rows_published = p_lines, exceptions_published = p_exceptions,
         counts = coalesce(p_counts, '{}'::jsonb), error = null
   where id = p_attempt;
  return jsonb_build_object('state', 'published', 'rows', p_lines, 'exceptions', p_exceptions);
end $$;

-- ---------------------------------------------------------------- fail / reap

-- Ends an attempt that did not publish. Holding rows go; a statement with no published result shows "failed" with the reason;
-- a statement that already has a result keeps it untouched.
create or replace function public.fail_statement_attempt(p_attempt uuid, p_reason text, p_state text default 'failed')
returns boolean language plpgsql security definer set search_path = public as $$
declare a public.statement_attempts%rowtype;
begin
  select * into a from public.statement_attempts where id = p_attempt for update;
  if not found or a.status <> 'processing' then return false; end if;
  delete from public.statement_lines_stage where attempt_id = p_attempt;
  delete from public.match_exceptions_stage where attempt_id = p_attempt;
  update public.statement_attempts
     set status = case when p_state = 'abandoned' then 'abandoned' else 'failed' end, finished_at = now(), error = left(p_reason, 2000)
   where id = p_attempt;
  if not exists (select 1 from public.statement_lines where file_id = a.file_id and org_id = a.org_id) then
    update public.statement_files set status = 'failed', error = left(p_reason, 2000) where id = a.file_id and status = 'processing';
  end if;
  return true;
end $$;

-- Closes attempts that went quiet (the host stopped the work). Optionally for one organisation and/or one file.
create or replace function public.reap_stale_statement_attempts(p_org uuid default null, p_minutes int default 10, p_file uuid default null)
returns int language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select id from public.statement_attempts
            where status = 'processing' and heartbeat_at < now() - make_interval(mins => p_minutes)
              and (p_org is null or org_id = p_org) and (p_file is null or file_id = p_file)
  loop
    if public.fail_statement_attempt(r.id, 'Processing was interrupted before it finished, so nothing was saved. Retry: the stored file is reused.', 'abandoned') then n := n + 1; end if;
  end loop;
  return n;
end $$;

revoke execute on function public.begin_statement_attempt(uuid, uuid, text, uuid, text, jsonb) from public, anon, authenticated;
revoke execute on function public.touch_statement_attempt(uuid) from public, anon, authenticated;
revoke execute on function public.publish_statement_attempt(uuid, text, int, int, text, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.fail_statement_attempt(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.reap_stale_statement_attempts(uuid, int, uuid) from public, anon, authenticated;
grant execute on function public.begin_statement_attempt(uuid, uuid, text, uuid, text, jsonb) to service_role;
grant execute on function public.touch_statement_attempt(uuid) to service_role;
grant execute on function public.publish_statement_attempt(uuid, text, int, int, text, jsonb, jsonb) to service_role;
grant execute on function public.fail_statement_attempt(uuid, text, text) to service_role;
grant execute on function public.reap_stale_statement_attempts(uuid, int, uuid) to service_role;
