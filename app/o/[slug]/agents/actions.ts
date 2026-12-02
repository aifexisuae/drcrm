'use server'
import { z } from 'zod'
import { loadOrg, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'
import { AGENT_CATALOGUE } from '@/lib/agents/catalogue'

const S = z.object({
  mode: z.enum(['preview', 'live']),
  max_steps: z.coerce.number().int().min(1).max(25),
  max_tokens: z.coerce.number().int().min(1000).max(200000),
  max_seconds: z.coerce.number().int().min(10).max(280),
  max_followups: z.coerce.number().int().min(0).max(20),
})

export async function saveAgentSettings(slug: string, agent: string, fd: FormData) {
  const path = `/o/${slug}/agents`
  const { sb, org } = await loadOrg(slug, path)
  if (!AGENT_CATALOGUE.some(a => a.key === agent && a.available)) back(path, 'error', 'This agent is not available yet.')
  const raw = fields(fd)
  const p = S.safeParse(raw)
  if (!p.success) back(path, 'error', 'Check the limits: steps 1 to 25, model tokens 1,000 to 200,000, seconds 10 to 280, follow-ups 0 to 20.')
  const { error } = await sb.rpc('save_agent_settings', {
    p_org: org.id, p_agent: agent, p_enabled: raw.enabled === 'on', p_mode: p.data.mode, p_max_steps: p.data.max_steps, p_max_tokens: p.data.max_tokens,
    p_max_seconds: p.data.max_seconds, p_max_followups: p.data.max_followups, p_owner: raw.owner || null,
  })
  if (error) back(path, 'error', friendly(error.message))
  back(path, 'ok', 'Agent settings saved.')
}

export async function replyToAgent(slug: string, caseId: string, fd: FormData) {
  const path = `/o/${slug}/agents`
  const { sb, org } = await loadOrg(slug, path)
  const reply = String(fields(fd).reply ?? '').trim()
  if (!reply) back(path, 'error', 'Write a reply first.')
  const { error } = await sb.rpc('agent_reply', { p_org: org.id, p_case: caseId, p_reply: reply })
  if (error) back(path, 'error', friendly(error.message))
  back(path, 'ok', 'Reply sent. The agent will pick the case up again.')
}


/** Approve or reject a follow-up draft. Approving does not send anything; it marks the text as ready for a person to send. */
export async function decideDraft(slug: string, draftId: string, status: 'approved' | 'rejected') {
  const path = `/o/${slug}/agents`
  const { sb, org } = await loadOrg(slug, path)
  const { error } = await sb.rpc('followup_draft_decide', { p_org: org.id, p_draft: draftId, p_status: status })
  if (error) back(path, 'error', friendly(error.message))
  back(path, 'ok', status === 'approved' ? 'Draft approved. Copy it and send it yourself; nothing was sent from here.' : 'Draft rejected.')
}
