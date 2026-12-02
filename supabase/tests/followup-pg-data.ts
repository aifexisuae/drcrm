// Test-only: the Statement Follow-up agent's data over a plain database connection.
import type { Client } from 'pg'
import type { FollowupData } from '../../lib/agents/followup/data'

export function pgFollowup(c: Client): FollowupData {
  return {
    async expected(org, id) {
      const r = await c.query(`select v.id, v.distributor_id, d.name distributor_name, v.period_start::text, v.period_end::text, v.due_date::text, v.state, v.days_overdue::int, v.file_id, v.filename, dr.owner_user_id
        from expected_statement_status v join distributors d on d.id=v.distributor_id left join distributor_reporting dr on dr.org_id=v.org_id and dr.distributor_id=v.distributor_id where v.org_id=$1 and v.id=$2`, [org, id])
      return r.rows[0] ?? null
    },
    async files(org, dist, days) { return (await c.query(`select id, filename, period_start::text, period_end::text, status, created_at::text from statement_files where org_id=$1 and distributor_id=$2 and created_at > now() - make_interval(days => $3) order by created_at desc limit 25`, [org, dist, days])).rows },
    async items(org, days) { return (await c.query(`select id, filename, subject, sender, received_at::text, status, reason, statement_file_id from agent_items where org_id=$1 and created_at > now() - make_interval(days => $2) order by created_at desc limit 200`, [org, days])).rows },
    async failureReasons(org, ids) { return ids.length ? (await c.query('select id file_id, error from statement_files where org_id=$1 and id = any($2::uuid[])', [org, ids])).rows : [] },
    async reminders(org, exp, days) { return (await c.query(`select audience, title, sent_at::text from reminder_log where org_id=$1 and expected_id=$2 and sent_at > now() - make_interval(days => $3)`, [org, exp, days])).rows },
    async drafts(org, exp, days) { return (await c.query(`select id, kind, status, created_at::text from followup_drafts where org_id=$1 and expected_id=$2 and created_at > now() - make_interval(days => $3)`, [org, exp, days])).rows },
    async createDraft(org, d) { return (await c.query('select followup_draft_create($1,$2,$3,$4,$5,$6,$7::jsonb) id', [org, d.expectedId, d.caseId, d.kind, d.subject, d.body, JSON.stringify(d.evidence)])).rows[0].id },
  }
}
