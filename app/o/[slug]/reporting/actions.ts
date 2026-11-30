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
    p_owner: raw.owner || null, p_manager: raw.manager || null,
  })
  if (error) back(path, 'error', friendly(error.message))
  back(path, 'ok', 'Statement schedule saved.')
}

export async function setExemption(slug: string, expectedId: string, exempt: boolean, fd: FormData) {
  const path = `/o/${slug}/reporting`
  const { sb } = await loadOrg(slug, path)
  const { error } = await sb.rpc('set_statement_exemption', { p_expected: expectedId, p_exempt: exempt, p_reason: String(fields(fd).reason ?? '') })
  if (error) back(path, 'error', friendly(error.message))
  back(path, 'ok', exempt ? 'Marked as not expected.' : 'Exemption removed.')
}

const Rule = z.object({ days: z.coerce.number().int().min(-30).max(60), audience: z.enum(['owner', 'manager', 'management']) })

export async function addRule(slug: string, fd: FormData) {
  const path = `/o/${slug}/reporting`
  const { sb, org } = await loadOrg(slug, path)
  const raw = fields(fd)
  const timing = raw.timing === 'before' ? -1 : 1
  const p = Rule.safeParse({ days: Number(raw.days) * timing, audience: raw.audience })
  if (!p.success) back(path, 'error', 'Choose the number of days (up to 30 before or 60 after) and who is reminded.')
  const { error } = await sb.rpc('save_reminder_rule', { p_org: org.id, p_id: null, p_days: p.data.days, p_audience: p.data.audience, p_active: true })
  if (error) back(path, 'error', friendly(error.message))
  back(path, 'ok', 'Reminder added.')
}

export async function toggleRule(slug: string, id: string, days: number, audience: string, active: boolean) {
  const path = `/o/${slug}/reporting`
  const { sb, org } = await loadOrg(slug, path)
  const { error } = await sb.rpc('save_reminder_rule', { p_org: org.id, p_id: id, p_days: days, p_audience: audience, p_active: active })
  if (error) back(path, 'error', friendly(error.message))
  back(path, 'ok', active ? 'Reminder turned on.' : 'Reminder turned off.')
}

export async function removeRule(slug: string, id: string) {
  const path = `/o/${slug}/reporting`
  const { sb, org } = await loadOrg(slug, path)
  const { error } = await sb.rpc('delete_reminder_rule', { p_org: org.id, p_id: id })
  if (error) back(path, 'error', friendly(error.message))
  back(path, 'ok', 'Reminder removed.')
}

export async function sendNow(slug: string) {
  const path = `/o/${slug}/reporting`
  const { sb, org } = await loadOrg(slug, path)
  const { data, error } = await sb.rpc('send_statement_reminders_now', { p_org: org.id })
  if (error) back(path, 'error', friendly(error.message))
  const n = Number(data ?? 0)
  back(path, 'ok', n === 0 ? 'Nothing to send right now. Everyone due a reminder has had one.' : `${n} reminder${n === 1 ? '' : 's'} sent.`)
}
