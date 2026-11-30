'use server'
import { z } from 'zod'
import { loadOrg, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'

const Cal = z.object({
  frequency: z.enum(['weekly', 'fortnightly', 'monthly']),
  due_days: z.coerce.number().int().min(0).max(90),
  grace_days: z.coerce.number().int().min(0).max(60),
  start_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
})

export async function saveCalendar(slug: string, distributorId: string, fd: FormData) {
  const path = `/o/${slug}/reporting`
  const { sb, org } = await loadOrg(slug, path)
  const raw = fields(fd)
  const p = Cal.safeParse(raw)
  if (!p.success) back(path, 'error', 'Choose how often, the due days (0 to 90), the grace days (0 to 60) and the first period.')
  const { error } = await sb.rpc('save_reporting_calendar', {
    p_org: org.id, p_dist: distributorId, p_frequency: p.data.frequency, p_due_days: p.data.due_days, p_grace_days: p.data.grace_days,
    p_start: p.data.start_from, p_active: raw.active === 'on',
  })
  if (error) back(path, 'error', friendly(error.message))
  back(path, 'ok', 'Reporting calendar saved.')
}

export async function setExemption(slug: string, expectedId: string, exempt: boolean, fd: FormData) {
  const path = `/o/${slug}/reporting`
  const { sb } = await loadOrg(slug, path)
  const { error } = await sb.rpc('set_statement_exemption', { p_expected: expectedId, p_exempt: exempt, p_reason: String(fields(fd).reason ?? '') })
  if (error) back(path, 'error', friendly(error.message))
  back(path, 'ok', exempt ? 'Marked as not expected.' : 'Exemption removed.')
}
