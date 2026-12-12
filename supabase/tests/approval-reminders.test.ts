import { describe, it, expect } from 'vitest'
import { vi } from 'vitest'
vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/admin', () => ({ supabaseAdmin: () => ({}) }))
vi.mock('@/lib/notify', () => ({ sendEmail: async () => ({ ok: true }) }))
import { reminderDue, remindable, localWeekday } from '../../lib/approvals/reminders'
import { waitingText, waitingDays, type InboxItem } from '../../lib/approvals/inbox'

const S = { reminder_frequency: 'daily' as const, skip_weekends: false, timezone: 'Asia/Kolkata', style: 'each' as const }
const T = (iso: string) => new Date(iso)
const item = (hoursAgo: number, now: number): InboxItem => ({ key: 'k' + hoursAgo, kind: 'commitment', id: 'x', label: 'L', group: 'G', title: 't', detail: 'd', since: new Date(now - hoursAgo * 3_600_000).toISOString(), href: '/x', action: 'Open' })

describe('reminder timing', () => {
  it('off sends nothing, but summary style always sends at least daily', () => {
    expect(reminderDue({ ...S, reminder_frequency: 'off' }, null, T('2026-12-14T03:00:00Z'))).toBe(false)
    expect(reminderDue({ ...S, reminder_frequency: 'off', style: 'digest' }, null, T('2026-12-14T03:00:00Z'))).toBe(true)
  })
  it('daily, every 2 days and weekly wait for their interval (with a few hours allowance)', () => {
    const now = T('2026-12-14T03:00:00Z')
    expect(reminderDue(S, null, now)).toBe(true)
    expect(reminderDue(S, T('2026-12-13T03:00:00Z'), now)).toBe(true)
    expect(reminderDue(S, T('2026-12-13T08:00:00Z'), now)).toBe(false)
    expect(reminderDue({ ...S, reminder_frequency: 'every_2_days' }, T('2026-12-13T03:00:00Z'), now)).toBe(false)
    expect(reminderDue({ ...S, reminder_frequency: 'every_2_days' }, T('2026-12-12T03:00:00Z'), now)).toBe(true)
    expect(reminderDue({ ...S, reminder_frequency: 'weekly' }, T('2026-12-08T03:00:00Z'), now)).toBe(false)
    expect(reminderDue({ ...S, reminder_frequency: 'weekly' }, T('2026-12-07T03:00:00Z'), now)).toBe(true)
  })
  it('skips Saturday and Sunday in the organisation time zone when asked', () => {
    expect(localWeekday(T('2026-12-12T03:00:00Z'), 'Asia/Kolkata')).toBe(6)            // Saturday
    expect(reminderDue({ ...S, skip_weekends: true }, null, T('2026-12-12T03:00:00Z'))).toBe(false)
    expect(reminderDue({ ...S, skip_weekends: true }, null, T('2026-12-13T03:00:00Z'))).toBe(false)   // Sunday
    expect(reminderDue({ ...S, skip_weekends: true }, null, T('2026-12-14T03:00:00Z'))).toBe(true)    // Monday
    expect(localWeekday(T('2026-12-12T03:00:00Z'), 'Not/AZone')).toBe(6)               // unknown zone falls back to UTC
  })
})

describe('what a reminder mentions', () => {
  const now = Date.UTC(2026, 11, 14, 3)
  it('leaves out brand-new items and items older than the stop limit', () => {
    const got = remindable([item(2, now), item(30, now), item(24 * 8, now)], { style: 'each', stop_after_days: 7 }, now)
    expect(got.map(i => i.key)).toEqual(['k30'])
  })
  it('summary style includes everything still inside the limit', () => {
    expect(remindable([item(2, now), item(30, now)], { style: 'digest', stop_after_days: 7 }, now).length).toBe(2)
  })
})

describe('waiting text', () => {
  const now = Date.UTC(2026, 11, 14, 12)
  it('says hours, then days', () => {
    expect(waitingText(new Date(now - 30 * 60_000).toISOString(), now)).toBe('Waiting less than an hour')
    expect(waitingText(new Date(now - 5 * 3_600_000).toISOString(), now)).toBe('Waiting 5 hours')
    expect(waitingText(new Date(now - 26 * 3_600_000).toISOString(), now)).toBe('Waiting 1 day')
    expect(waitingText(new Date(now - 49 * 3_600_000).toISOString(), now)).toBe('Waiting 2 days')
    expect(waitingDays(new Date(now - 49 * 3_600_000).toISOString(), now)).toBe(2)
  })
})
