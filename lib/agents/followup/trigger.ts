import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Opens a Statement Follow-up case for every overdue or failed expected statement in organisations that switched the agent on.
 * The case key holds the statement and its state, so a repeated tick returns the same case and a statement that changes state gets a fresh one.
 * At most `limit` per tick, oldest first. Never throws.
 */
export async function openFollowupCases(admin: SupabaseClient, limit = 10): Promise<number> {
  try {
    const { data: on } = await admin.from('agent_settings').select('org_id').eq('agent', 'statement_followup').eq('enabled', true)
    let opened = 0
    for (const o of on ?? []) {
      if (opened >= limit) break
      const { data: rows } = await admin.from('expected_statement_status').select('id,state,period_end').eq('org_id', o.org_id).in('state', ['overdue', 'failed']).order('period_end').limit(limit)
      for (const r of rows ?? []) {
        if (opened >= limit) break
        const { data } = await admin.rpc('agent_open_case', { p_org: o.org_id, p_agent: 'statement_followup', p_subject_type: 'expected_statement', p_subject_id: r.id, p_goal: 'Find out why this distributor statement is late or failed, and draft one follow-up for a person to approve.', p_key: `exp:${r.id}:${r.state}`, p_user: null })
        if ((data as { created?: boolean } | null)?.created) opened++
      }
    }
    return opened
  } catch { return 0 }
}
