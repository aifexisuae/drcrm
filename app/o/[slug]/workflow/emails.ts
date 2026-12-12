'use server'
import { z } from 'zod'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { ZONES } from '@/lib/approvals/zones'

const S = z.object({
  enabled: z.boolean(),
  style: z.enum(['each', 'digest']),
  reminder_frequency: z.enum(['off', 'daily', 'every_2_days', 'weekly']),
  skip_weekends: z.boolean(),
  stop_after_days: z.number().int().min(1).max(60),
  escalate_after_days: z.number().int().min(1).max(60).nullable(),
  timezone: z.enum(ZONES),
})

/** Organisation-wide rules for approval emails (Approval workflow screen). Needs the "Manage approval workflow" permission. */
export async function saveApprovalEmails(slug: string, fd: FormData) {
  const path = `/o/${slug}/workflow`
  const { sb, org } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'workflow.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const esc = String(fd.get('escalate') ?? 'off')
  const p = S.safeParse({
    enabled: fd.get('enabled') === 'on',
    style: fd.get('style'),
    reminder_frequency: fd.get('reminders'),
    skip_weekends: fd.get('weekends') === 'on',
    stop_after_days: Number(fd.get('stop') || 7),
    escalate_after_days: esc === 'off' ? null : Number(esc),
    timezone: fd.get('tz'),
  })
  if (!p.success) back(path, 'error', 'Check the approval email settings.')
  const { error } = await sb.from('approval_email_settings').upsert({ org_id: org.id, ...p.data, updated_at: new Date().toISOString() }, { onConflict: 'org_id' })
  if (error) back(path, 'error', error.message)
  back(path, 'ok', 'Approval email settings saved.')
}
