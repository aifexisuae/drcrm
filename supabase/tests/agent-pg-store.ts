// Test-only: the runner's storage over a plain database connection (the application uses lib/agents/store.ts over Supabase).
import type { Client } from 'pg'
import type { AgentStore, CaseRow, StepRow } from '../../lib/agents/types'

export function pgStore(c: Client, spy: { notes: { orgId: string; userId: string | null; title: string }[] } = { notes: [] }): AgentStore & { spy: typeof spy } {
  const j = (v: unknown) => JSON.stringify(v ?? null)
  return {
    spy,
    async loadCase(id) { return ((await c.query('select * from agent_cases where id=$1', [id])).rows[0] as CaseRow | undefined) ?? null },
    async loadSettings(org, agent) { return (await c.query('select * from agent_settings where org_id=$1 and agent=$2', [org, agent])).rows[0] ?? null },
    async claim(id, w, lease) { return (await c.query('select agent_claim_case($1,$2,$3) ok', [id, w, lease])).rows[0].ok },
    async release(id, w, p) {
      return (await c.query('select agent_release_case($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12) ok',
        [id, w, p.status, p.outcome, p.nextAction, p.awaitingEvent, p.nextEventAt, j(p.state), j(p.evidence), p.steps, p.tokens, p.followups])).rows[0].ok
    },
    async maxSeq(id) { return Number((await c.query('select coalesce(max(seq),0) m from agent_steps where case_id=$1', [id])).rows[0].m) },
    async addStep(s) {
      await c.query('insert into agent_steps (org_id,case_id,run_id,seq,kind,tool,args,ok,summary,result,tokens,ms) values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10::jsonb,$11,$12)',
        [s.orgId, s.caseId, s.runId, s.seq, s.kind, s.tool ?? null, j(s.args), s.ok, s.summary, j(s.result), s.tokens, s.ms])
    },
    async recentSteps(id, n) { return ((await c.query('select seq,kind,tool,args,ok,summary,result from agent_steps where case_id=$1 order by seq desc limit $2', [id, n])).rows as StepRow[]).reverse() },
    async claimAction(org, caseId, tool, args, key, status) { return (await c.query('select agent_claim_action($1,$2,$3,$4::jsonb,$5,$6) r', [org, caseId, tool, j(args), key, status])).rows[0].r },
    async promoteAction(id) { return ((await c.query(`update agent_actions set status='claimed' where id=$1 and status='proposed'`, [id])).rowCount ?? 0) === 1 },
    async finishAction(id, status, result, reason) { await c.query('update agent_actions set status=$2, result=$3::jsonb, reason=$4, applied_at=case when $2=\'applied\' then now() end where id=$1', [id, status, j(result), reason ?? null]) },
    async userCan(org, user, perm) {
      return ((await c.query(`select 1 from memberships m join role_permissions rp on rp.role_id=m.role_id and rp.org_id=m.org_id where m.org_id=$1 and m.user_id=$2 and m.status='active' and rp.permission_key=$3`, [org, user, perm])).rowCount ?? 0) > 0
    },
    async notify(orgId, userId, title) { spy.notes.push({ orgId, userId, title }) },
    async dueCases(limit) { return (await c.query('select case_id, org_id, agent from agent_due_cases($1)', [limit])).rows },
  }
}
