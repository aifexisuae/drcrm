-- Every data row of a statement file is accounted for: imported, held for review, duplicate, deliberately excluded, or unreadable.
-- The rows are staged with the attempt and published in the same transaction as the sales lines (see migration 31), so the row
-- outcomes and the ledger always agree. Run migration 31 first.

create table public.statement_source_rows (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  file_id uuid not null,
  attempt_id uuid not null,
  row_no int not null,                       -- the row number in the original file (header is row 1 or later)
  outcome text not null check (outcome in ('imported','review','duplicate','excluded','unreadable')),
  reason text,                               -- why, for anything that needs attention
  classification text,                       -- the sales line's classification (matched, floating, no_product, exception ...)
  line_id uuid,                              -- the sales line this row fed (several rows can feed one line in stock-and-sale files)
  amount numeric(18,4),                      -- file value basis, sales sign (credit notes and returns negative); null = unknown or not a sale
  currency text,
  detail jsonb not null default '{}'::jsonb, -- what the row said: ref, date, chemist, item, qty, raw_amount
  created_at timestamptz not null default now(),
  foreign key (org_id, file_id) references public.statement_files(org_id, id) on delete cascade,
  unique (file_id, row_no)
);
create index statement_source_rows_file on public.statement_source_rows (org_id, file_id, outcome, row_no);

-- Holding table for the attempt (same columns and defaults, no constraints).
create table public.statement_source_rows_stage (like public.statement_source_rows including defaults);
create index statement_source_rows_stage_attempt on public.statement_source_rows_stage (attempt_id);

alter table public.statement_source_rows enable row level security;
alter table public.statement_source_rows_stage enable row level security;
revoke all on public.statement_source_rows, public.statement_source_rows_stage from anon, authenticated;
grant select on public.statement_source_rows to authenticated;
create policy statement_source_rows_select on public.statement_source_rows for select to authenticated
  using (public.has_permission(org_id, 'statements.view'));

-- Counts and amounts per outcome, next to what was saved to the ledger for the same file, so the screen can show they agree.
create or replace function public.statement_source_summary(p_file uuid) returns jsonb
language sql stable security invoker set search_path = public as $$
  select jsonb_build_object(
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object('outcome', outcome, 'rows', n, 'amount', amt, 'unknown', unk) order by outcome)
      from (select outcome, count(*) n, sum(amount) amt, count(*) filter (where amount is null) unk
              from public.statement_source_rows where file_id = p_file group by outcome) x), '[]'::jsonb),
    'lines', (select jsonb_build_object('n', count(*), 'value', coalesce(sum(value), 0)) from public.statement_lines where file_id = p_file)
  );
$$;
grant execute on function public.statement_source_summary(uuid) to authenticated;

-- ---------------------------------------------------------------- publish, now with the source rows

drop function if exists public.publish_statement_attempt(uuid, text, int, int, text, jsonb, jsonb);

create or replace function public.publish_statement_attempt(
  p_attempt uuid, p_status text, p_lines int, p_exceptions int, p_note text, p_counts jsonb, p_aliases jsonb, p_sources int default 0
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  a public.statement_attempts%rowtype;
  v_cols text;
  v_n int;
  v_x int;
  v_s int;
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
  select count(*) into v_s from public.statement_source_rows_stage where attempt_id = p_attempt and org_id = a.org_id;
  if v_n <> p_lines or v_x <> p_exceptions or v_s <> p_sources then
    raise exception 'Staged rows are incomplete (% of % lines, % of % review items, % of % source rows). Nothing was published.', v_n, p_lines, v_x, p_exceptions, v_s, p_sources using errcode = '55000';
  end if;

  select string_agg(quote_ident(attname), ',' order by attnum) into v_cols
    from pg_attribute where attrelid = 'public.statement_lines'::regclass and attnum > 0 and not attisdropped;
  execute format('insert into public.statement_lines (%1$s) select %1$s from public.statement_lines_stage where attempt_id = $1', v_cols) using p_attempt;
  select string_agg(quote_ident(attname), ',' order by attnum) into v_cols
    from pg_attribute where attrelid = 'public.match_exceptions'::regclass and attnum > 0 and not attisdropped;
  execute format('insert into public.match_exceptions (%1$s) select %1$s from public.match_exceptions_stage where attempt_id = $1', v_cols) using p_attempt;

  -- the row-by-row account of the file replaces any earlier one for this file (there is none while no lines exist)
  delete from public.statement_source_rows where file_id = a.file_id and org_id = a.org_id;
  select string_agg(quote_ident(attname), ',' order by attnum) into v_cols
    from pg_attribute where attrelid = 'public.statement_source_rows'::regclass and attnum > 0 and not attisdropped;
  execute format('insert into public.statement_source_rows (%1$s) select %1$s from public.statement_source_rows_stage where attempt_id = $1', v_cols) using p_attempt;

  for e in select * from jsonb_array_elements(coalesce(p_aliases, '[]'::jsonb)) loop
    update public.products p
       set aliases = p.aliases || coalesce((select array_agg(distinct x) from jsonb_array_elements_text(e -> 'add') x where not (x = any(p.aliases))), '{}')
     where p.id = (e ->> 'product_id')::uuid and p.org_id = a.org_id;
  end loop;

  delete from public.statement_lines_stage where attempt_id = p_attempt;
  delete from public.match_exceptions_stage where attempt_id = p_attempt;
  delete from public.statement_source_rows_stage where attempt_id = p_attempt;
  update public.statement_files
     set status = p_status, row_count = p_lines, error = nullif(p_note, ''), last_attempt_id = p_attempt
   where id = a.file_id;
  update public.statement_attempts
     set status = 'succeeded', finished_at = now(), heartbeat_at = now(), rows_published = p_lines, exceptions_published = p_exceptions,
         counts = coalesce(p_counts, '{}'::jsonb), error = null
   where id = p_attempt;
  return jsonb_build_object('state', 'published', 'rows', p_lines, 'exceptions', p_exceptions, 'source_rows', p_sources);
end $$;

-- fail: the source-row holding rows go too
create or replace function public.fail_statement_attempt(p_attempt uuid, p_reason text, p_state text default 'failed')
returns boolean language plpgsql security definer set search_path = public as $$
declare a public.statement_attempts%rowtype;
begin
  select * into a from public.statement_attempts where id = p_attempt for update;
  if not found or a.status <> 'processing' then return false; end if;
  delete from public.statement_lines_stage where attempt_id = p_attempt;
  delete from public.match_exceptions_stage where attempt_id = p_attempt;
  delete from public.statement_source_rows_stage where attempt_id = p_attempt;
  update public.statement_attempts
     set status = case when p_state = 'abandoned' then 'abandoned' else 'failed' end, finished_at = now(), error = left(p_reason, 2000)
   where id = p_attempt;
  if not exists (select 1 from public.statement_lines where file_id = a.file_id and org_id = a.org_id) then
    update public.statement_files set status = 'failed', error = left(p_reason, 2000) where id = a.file_id and status = 'processing';
  end if;
  return true;
end $$;

revoke execute on function public.publish_statement_attempt(uuid, text, int, int, text, jsonb, jsonb, int) from public, anon, authenticated;
grant execute on function public.publish_statement_attempt(uuid, text, int, int, text, jsonb, jsonb, int) to service_role;
