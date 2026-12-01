import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { AgentSettings, AgentStore, CaseRow, StepRow } from './types'

/** The runner's storage over the application's service client. Every statement carries the organisation or a case that already belongs to it. */
export function supabaseStore(admin: SupabaseClient): AgentStore {
  const fail = (e: { message: string } | null) => { if (e) throw new Error(e.message) }
  return {
    async loadCase(id) { const { data, error } = await admin.from('agent_cases').select('*').eq('id', id).maybeSingle(); fail(error); return (data as CaseRow | null) ?? null },
    async loadSettings(org, agent) { const { data, error } = await admin.from('agent_settings').select('*').eq('org_id', org).eq('agent', agent).maybeSingle(); fail(error); return (data as AgentSettings | null) ?? null },
    async claim(id, worker, lease) { const { data, error } = await admin.rpc('agent_claim_case', { p_case: id, p_worker: worker, p_lease_seconds: lease }); fail(error); return data === true },
    async release(id, worker, p) {
      const { data, error } = await admin.rpc('agent_release_case', {
        p_case: id, p_worker: worker, p_status: p.status, p_outcome: p.outcome, p_next_action: p.nextAction, p_awaiting_event: p.awaitingEvent, p_next_event_at: p.nextEventAt,
        p_state: p.state, p_evidence: p.evidence, p_steps: p.steps, p_tokens: p.tokens, p_followups: p.followups,
      })
      fail(error); return data === true
    },
    async maxSeq(id) { const { data, error } = await admin.from('agent_steps').select('seq').eq('case_id', id).order('seq', { ascending: false }).limit(1); fail(error); return Number(data?.[0]?.seq ?? 0) },
    async addStep(s) {
      const { error } = await admin.from('agent_steps').insert({ org_id: s.orgId, case_id: s.caseId, run_id: s.runId, seq: s.seq, kind: s.kind, tool: s.tool ?? null, args: s.args ?? null, ok: s.ok, summary: s.summary, result: s.result ?? null, tokens: s.tokens, ms: s.ms })
      fail(error)
    },
    async recentSteps(id, n) {
      const { data, error } = await admin.from('agent_steps').select('seq,kind,tool,args,ok,summary,result').eq('case_id', id).order('seq', { ascending: false }).limit(n)
      fail(error); return ((data ?? []) as StepRow[]).reverse()
    },
    async claimAction(org, caseId, tool, args, key, status) {
      const { data, error } = await admin.rpc('agent_claim_action', { p_org: org, p_case: caseId, p_tool: tool, p_args: args ?? {}, p_key: key, p_status: status })
      fail(error); return data as { id: string; fresh: boolean; status: string; result: unknown }
    },
    async promoteAction(id) { const { data, error } = await admin.from('agent_actions').update({ status: 'claimed' }).eq('id', id).eq('status', 'proposed').select('id'); fail(error); return (data?.length ?? 0) === 1 },
    async finishAction(id, status, result, reason) { const { error } = await admin.from('agent_actions').update({ status, result: result ?? null, reason: reason ?? null, applied_at: status === 'applied' ? new Date().toISOString() : null }).eq('id', id); fail(error) },
    async userCan(org, userId, perm) {
      const { data: m } = await admin.from('memberships').select('role_id').eq('org_id', org).eq('user_id', userId).eq('status', 'active').maybeSingle()
      if (!m?.role_id) return false
      const { count } = await admin.from('role_permissions').select('permission_key', { count: 'exact', head: true }).eq('org_id', org).eq('role_id', m.role_id).eq('permission_key', perm)
      return (count ?? 0) > 0
    },
    async notify(org, userId, title, body, link) {
      if (userId) await admin.rpc('notify_user', { p_org: org, p_user: userId, p_type: 'agent.case', p_title: title, p_body: body, p_link: link, p_severity: 'warning' })
      else await admin.rpc('notify_permission', { p_org: org, p_perm: 'agents.manage', p_type: 'agent.case', p_title: title, p_body: body, p_link: link, p_severity: 'warning' })
    },
    async dueCases(limit) { const { data, error } = await admin.rpc('agent_due_cases', { p_limit: limit }); fail(error); return (data ?? []) as { case_id: string; org_id: string; agent: string }[] },
  }
}
