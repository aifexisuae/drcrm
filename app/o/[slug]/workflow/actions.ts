'use server'
import { z } from 'zod'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { STEPS } from '@/lib/workflow'

const Row = z.object({
  enabled: z.boolean(), approvals: z.number().int().min(1).max(3), role: z.string().uuid().nullable(),
  self: z.boolean(), threshold: z.number().min(0).max(1_000_000_000),
})

export async function saveWorkflow(slug: string, fd: FormData) {
  const path = `/o/${slug}/workflow`
  const { sb, org } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'workflow.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const rows = []
  for (const s of STEPS) {
    const g = (k: string) => fd.get(`${s.key}_${k}`)
    const p = Row.safeParse({
      enabled: s.locked ? true : g('enabled') === 'on',
      approvals: s.single ? 1 : Number(g('approvals') || 1),
      role: g('role') ? String(g('role')) : null,
      self: s.locked ? false : g('self') === 'on',
      threshold: s.amount ? Number(g('threshold') || 0) : 0,
    })
    if (!p.success) back(path, 'error', `Check the values for “${s.label}”.`)
    rows.push({
      org_id: org.id, step: s.key, enabled: p.data.enabled, approvals_required: p.data.approvals, approver_role_id: p.data.role,
      allow_self_approval: p.data.self, threshold_amount: p.data.threshold,
    })
  }
  // Switch steps on before others are switched off, so the "keep one verification step" rule is never tripped halfway through.
  rows.sort((a, b) => Number(b.enabled) - Number(a.enabled))
  const { error } = await sb.from('org_workflow_settings').upsert(rows, { onConflict: 'org_id,step' })
  if (error) back(path, 'error', error.message.includes('At least one of MR') ? 'Keep at least one of MR verification and ASM verification switched on.' : error.message)
  back(path, 'ok', 'Approval workflow saved. It applies to approvals from now on; records already approved are unchanged.')
}

export async function resetWorkflow(slug: string) {
  const path = `/o/${slug}/workflow`
  const { sb, org } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'workflow.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const { error } = await sb.from('org_workflow_settings').delete().eq('org_id', org.id)
  if (error) back(path, 'error', error.message)
  back(path, 'ok', 'Approval workflow reset to the standard defaults.')
}
