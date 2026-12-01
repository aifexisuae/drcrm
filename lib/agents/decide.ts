import 'server-only'
import { runAI } from '@/lib/ai/router'
import type { Decide } from './types'

/** The model call for agent steps: the organisation's own model chain and budgets, the same gateway as every other AI feature. */
export function aiDecide(orgId: string, userId: string | null): Decide {
  return async ({ system, user, deadline }) => {
    const r = await runAI({ orgId, userId, purpose: 'agent_case', light: false, deadline, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] })
    return r.ok && r.text ? { ok: true, text: r.text } : { ok: false, reason: r.trail.map(t => `${t.label}: ${t.outcome}`).join('; ').slice(0, 200) || 'no model available' }
  }
}
