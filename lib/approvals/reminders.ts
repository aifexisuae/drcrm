import 'server-only'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { loadSettings } from '@/lib/workflow'
import { sendEmail } from '@/lib/notify'
import { loadInbox, waitingText, waitingDays, type InboxItem } from './inbox'

export type EmailSettings = {
  enabled: boolean; style: 'each' | 'digest'; reminder_frequency: 'off' | 'daily' | 'every_2_days' | 'weekly'
  skip_weekends: boolean; stop_after_days: number; escalate_after_days: number | null; timezone: string
}
export const DEFAULT_EMAIL_SETTINGS: EmailSettings = {
  enabled: true, style: 'each', reminder_frequency: 'off', skip_weekends: false, stop_after_days: 7, escalate_after_days: null, timezone: 'Asia/Kolkata',
}
const INTERVAL_DAYS = { off: 0, daily: 1, every_2_days: 2, weekly: 7 } as const

/** Day of the week (0 = Sunday) where the organisation is. Falls back to UTC for an unknown time zone. */
export function localWeekday(now: Date, tz: string): number {
  try { return ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 } as Record<string, number>)[new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: tz }).format(now)] ?? now.getUTCDay() }
  catch { return now.getUTCDay() }
}

/** Is a reminder due now? `last` is when this person was last reminded. A 3-hour allowance covers the daily job running a little later than the day before. */
export function reminderDue(s: Pick<EmailSettings, 'reminder_frequency' | 'skip_weekends' | 'timezone' | 'style'>, last: Date | null, now: Date): boolean {
  // "Summary" style sends no email per item, so the summary is the only email: it goes at least daily.
  const freq = s.reminder_frequency === 'off' && s.style === 'digest' ? 'daily' : s.reminder_frequency
  if (freq === 'off') return false
  if (s.skip_weekends) { const d = localWeekday(now, s.timezone); if (d === 0 || d === 6) return false }
  if (!last) return true
  return now.getTime() - last.getTime() >= INTERVAL_DAYS[freq] * 86_400_000 - 3 * 3_600_000
}

/** Items a reminder should mention: waiting a while, and not so old that the organisation has asked us to stop. */
export function remindable(items: InboxItem[], s: Pick<EmailSettings, 'style' | 'stop_after_days'>, now: number): InboxItem[] {
  const minHours = s.style === 'digest' ? 0 : 20   // a person who got an email for each item is reminded only about what is still open the next day
  return items.filter(i => (now - new Date(i.since).getTime()) / 3_600_000 >= minHours && waitingDays(i.since, now) < s.stop_after_days)
}

const list = (items: InboxItem[], now: number) => items.slice(0, 10).map(i => `• ${i.label}: ${i.title} (${waitingText(i.since, now).toLowerCase()})`).join('\n') + (items.length > 10 ? `\n…and ${items.length - 10} more` : '')

/**
 * Daily job: a reminder summary to each person with items waiting (if the organisation's frequency says so), and one escalation summary to the
 * people who manage the workflow for items waiting longer than the organisation's limit. Each is logged, so nothing is sent twice.
 */
export async function runApprovalReminders(now = new Date()): Promise<{ reminders: number; escalations: number }> {
  const admin = supabaseAdmin()
  const site = (process.env.NEXT_PUBLIC_SITE_URL ?? '').replace(/\/$/, '')
  let reminders = 0, escalations = 0
  const { data: orgs } = await admin.from('organizations').select('id,slug,name,status')
  for (const org of orgs ?? []) {
    if (org.status === 'suspended') continue
    const { data: row } = await admin.from('approval_email_settings').select('*').eq('org_id', org.id).maybeSingle()
    const s: EmailSettings = { ...DEFAULT_EMAIL_SETTINGS, ...(row ?? {}) } as EmailSettings
    if (!s.enabled) continue
    const wantReminder = s.reminder_frequency !== 'off' || s.style === 'digest'
    if (!wantReminder && !s.escalate_after_days) continue

    const { data: mem } = await admin.from('memberships').select('user_id,role_id').eq('org_id', org.id).eq('status', 'active')
    const { data: rp } = await admin.from('role_permissions').select('role_id,permission_key').eq('org_id', org.id)
    const permsOf = new Map<string, string[]>()
    for (const r of rp ?? []) (permsOf.get(r.role_id) ?? permsOf.set(r.role_id, []).get(r.role_id)!).push(r.permission_key)
    const { data: prefs } = await admin.from('approval_email_user').select('user_id,email_enabled,reminders_enabled').eq('org_id', org.id)
    const pref = new Map((prefs ?? []).map(p => [p.user_id as string, p]))
    const wf = await loadSettings(admin, org.id)
    const open = `${site}/o/${org.slug}/inbox`
    const all = new Map<string, InboxItem>()
    const admins: string[] = []

    for (const m of mem ?? []) {
      const perms = permsOf.get(m.role_id) ?? []
      if (perms.includes('workflow.manage')) admins.push(m.user_id)
      const mine = await loadInbox({ sb: admin, orgId: org.id, userId: m.user_id, perms, wf })
      for (const i of mine) all.set(i.key, i)
      const p = pref.get(m.user_id)
      if (!wantReminder || !mine.length || p?.email_enabled === false || p?.reminders_enabled === false) continue
      const { data: last } = await admin.from('approval_email_log').select('sent_at').eq('org_id', org.id).eq('user_id', m.user_id).eq('kind', 'reminder').order('sent_at', { ascending: false }).limit(1).maybeSingle()
      if (!reminderDue(s, last ? new Date(last.sent_at) : null, now)) continue
      const items = remindable(mine, s, now.getTime())
      if (!items.length) continue
      const { data: prof } = await admin.from('profiles').select('email,full_name').eq('id', m.user_id).maybeSingle()
      if (!prof?.email) continue
      const r = await sendEmail(prof.email, `${items.length} approval${items.length === 1 ? '' : 's'} waiting for you`,
        `Hi${prof.full_name ? ' ' + String(prof.full_name).split(' ')[0] : ''},\n\nThese are still waiting for you:\n\n${list(items, now.getTime())}\n\nYou get this reminder because the organisation sends approval reminders. You can switch approval emails off under My settings.`,
        { fromName: org.name, button: { label: 'Open Approval inbox', url: open }, idempotencyKey: `rem-${org.id}-${m.user_id}-${now.toISOString().slice(0, 10)}` })
      if (r.ok) { await admin.from('approval_email_log').insert({ org_id: org.id, user_id: m.user_id, kind: 'reminder' }); reminders++ }
    }

    if (s.escalate_after_days && admins.length) {
      const late = [...all.values()].filter(i => waitingDays(i.since, now.getTime()) >= s.escalate_after_days!)
      for (const a of admins) {
        const p = pref.get(a)
        if (p?.email_enabled === false) continue
        const { data: done } = await admin.from('approval_email_log').select('entity_key').eq('org_id', org.id).eq('user_id', a).eq('kind', 'escalation').in('entity_key', late.map(i => i.key))
        const seen = new Set((done ?? []).map(d => d.entity_key as string))
        const fresh = late.filter(i => !seen.has(i.key))
        if (!fresh.length) continue
        const { data: prof } = await admin.from('profiles').select('email').eq('id', a).maybeSingle()
        if (!prof?.email) continue
        const r = await sendEmail(prof.email, `${fresh.length} approval${fresh.length === 1 ? ' has' : 's have'} been waiting more than ${s.escalate_after_days} days`,
          `These approvals have been waiting longer than ${s.escalate_after_days} days:\n\n${list(fresh, now.getTime())}\n\nYou get this because you manage the approval workflow.`,
          { fromName: org.name, button: { label: 'Open Approval inbox', url: open }, idempotencyKey: `esc-${org.id}-${a}-${now.toISOString().slice(0, 10)}` })
        if (r.ok) { await admin.from('approval_email_log').insert(fresh.map(i => ({ org_id: org.id, user_id: a, kind: 'escalation', entity_key: i.key }))); escalations++ }
      }
    }
  }
  return { reminders, escalations }
}
