// Statement Follow-up agent: comparisons with no framework or database imports.
export type Expected = { id: string; distributor_id: string; distributor_name: string | null; period_start: string; period_end: string; due_date: string; state: string; days_overdue: number; file_id: string | null; filename: string | null; owner_user_id: string | null }
export type FileCand = { id: string; filename: string; period_start: string; period_end: string; status: string; created_at: string }
export type ItemCand = { id: string; filename: string; subject: string | null; sender: string | null; received_at: string | null; status: string; reason: string | null; statement_file_id: string | null }

const day = (s: string) => Date.parse(s.slice(0, 10) + 'T00:00:00Z')
const DAY = 86400_000

/** Does the file's period cover the expected one (two days of slack at each edge, the same as the tracker uses)? */
export const covers = (f: { period_start: string; period_end: string }, e: { period_start: string; period_end: string }) =>
  day(f.period_start) <= day(e.period_start) + 2 * DAY && day(f.period_end) >= day(e.period_end) - 2 * DAY

export type Verdict = 'covers_period' | 'wrong_period' | 'failed'
export function judgeFile(f: FileCand, e: Expected): Verdict {
  if (!covers(f, e)) return 'wrong_period'
  return f.status === 'failed' ? 'failed' : 'covers_period'
}

/** How many months (30 days) the file is away from the expected period. */
export const monthsOff = (f: { period_start: string }, e: { period_start: string }) => Math.round((day(f.period_start) - day(e.period_start)) / (30 * DAY))

/** Text that came from outside (file names, subject lines, senders) is data. Strip control characters and cap the length before the model sees it. */
export const clean = (s: string | null | undefined, n = 160) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n)

/** Words of the distributor's name that identify it in a file name, subject or sender. */
export function nameWords(name: string | null): string[] {
  const noise = new Set(['pvt', 'ltd', 'private', 'limited', 'pharma', 'pharmaceuticals', 'distributors', 'distributor', 'and', 'the', 'co', 'company', 'medicals', 'agencies', 'traders'])
  return String(name ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3 && !noise.has(w))
}
export const mentions = (words: string[], ...texts: (string | null | undefined)[]) => {
  const hay = texts.join(' ').toLowerCase()
  return words.length > 0 && words.some(w => hay.includes(w))
}

export const periodLabel = (e: { period_start: string; period_end: string }) => `${e.period_start} to ${e.period_end}`
