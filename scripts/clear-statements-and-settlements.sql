-- CLEAR STATEMENTS AND THEIR SETTLEMENTS so the same files can be uploaded and settled again.
-- Removes, for ONE organisation and a period range: statement files, their lines, match exceptions, review drafts, import-agent records
-- for those files (so the agent can fetch them again), and every settlement in the range with its lines, approvals, advance deductions
-- and adjustments. Advances become available again (their deduction is removed).
-- NOT touched: doctors, pharmacies, products, prices, aliases and distributor codes, commitments, advances, rules, users, learned PDF layouts.
-- The audit log is append-only and is not changed, but deletions made by this script are not logged in it (triggers are bypassed).
-- Safe to re-run. To PREVIEW only, change the last word of the script from commit to rollback.
--
-- EDIT THESE THREE LINES, then run the whole script:
begin;
create temp table _p on commit drop as select 'nemustest'::text as slug, date '2000-01-01' as from_d, date '2100-12-31' as to_d;

set local session_replication_role = replica;   -- lets the cleanup bypass the "locked settlement" guards
create temp table _res (step text, rows_removed bigint) on commit drop;

do $$
declare v_org uuid; v_from date; v_to date; n bigint;
begin
  select o.id, p.from_d, p.to_d into v_org, v_from, v_to from _p p join public.organizations o on o.slug = p.slug;
  if v_org is null then raise exception 'Organisation slug not found - check the slug on the first line'; end if;

  create temp table _set on commit drop as select id from public.settlements where org_id = v_org and period_start >= v_from and period_end <= v_to;
  create temp table _files on commit drop as select id, storage_path from public.statement_files where org_id = v_org and period_start >= v_from and period_end <= v_to;
  create temp table _lines on commit drop as select id from public.statement_lines where org_id = v_org and file_id in (select id from _files);

  -- Lines of these files that feed a settlement OUTSIDE the range would be orphaned: stop rather than damage it.
  if exists (select 1 from public.settlement_lines sl where sl.org_id = v_org and sl.line_id in (select id from _lines) and sl.settlement_id not in (select id from _set)) then
    raise exception 'Some statement lines belong to a settlement outside this period range. Widen the range so those settlements are included.';
  end if;

  delete from public.workflow_approvals where org_id = v_org and entity_id in (select id from _set);  get diagnostics n = row_count; insert into _res values ('workflow approvals', n);
  delete from public.settlement_approvals where org_id = v_org and settlement_id in (select id from _set); get diagnostics n = row_count; insert into _res values ('settlement approvals', n);
  delete from public.advance_applications where org_id = v_org and settlement_id in (select id from _set); get diagnostics n = row_count; insert into _res values ('advance deductions released', n);
  delete from public.manual_adjustments where org_id = v_org and settlement_id in (select id from _set); get diagnostics n = row_count; insert into _res values ('manual adjustments', n);
  delete from public.settlement_lines where org_id = v_org and settlement_id in (select id from _set); get diagnostics n = row_count; insert into _res values ('settlement lines', n);
  delete from public.settlements where org_id = v_org and id in (select id from _set); get diagnostics n = row_count; insert into _res values ('settlements', n);

  delete from public.match_exceptions where org_id = v_org and line_id in (select id from _lines); get diagnostics n = row_count; insert into _res values ('exceptions', n);
  delete from public.statement_lines where org_id = v_org and id in (select id from _lines); get diagnostics n = row_count; insert into _res values ('statement lines', n);
  delete from public.statement_match_decisions where org_id = v_org and file_id in (select id from _files); get diagnostics n = row_count; insert into _res values ('review drafts', n);
  delete from public.agent_items where org_id = v_org and statement_file_id in (select id from _files); get diagnostics n = row_count; insert into _res values ('import-agent records', n);
  delete from public.statement_files where org_id = v_org and id in (select id from _files); get diagnostics n = row_count; insert into _res values ('statement files', n);
end $$;

select * from _res order by step;
commit;
