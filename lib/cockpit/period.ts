/** The reporting period the cockpit shows. Pure: the page passes today's date and the organisation's country. */
export type PeriodKey = 'month' | 'prev' | 'fy' | 'custom'
export type Period = { key: PeriodKey; from: string; to: string; label: string; isDefault: boolean; month: string | null; qs: string }

export const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: 'month', label: 'Current month' }, { key: 'prev', label: 'Previous month' }, { key: 'fy', label: 'Financial year' }, { key: 'custom', label: 'Custom range' },
]
const iso = (d: Date) => d.toISOString().slice(0, 10)
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d))
const DATE = /^\d{4}-\d{2}-\d{2}$/
const valid = (s: string | undefined) => !!s && DATE.test(s) && iso(new Date(s + 'T00:00:00Z')) === s

/** India's financial year starts in April; everywhere else it is the calendar year. */
export const fyStartMonth = (country: string) => (country === 'IN' ? 4 : 1)

export function resolvePeriod(sp: { p?: string; from?: string; to?: string }, today: string, country: string): Period {
  const t = new Date(today + 'T00:00:00Z'), y = t.getUTCFullYear(), m = t.getUTCMonth()
  const key = (PERIODS.some(p => p.key === sp.p) ? sp.p : 'month') as PeriodKey
  const monthEnd = (yy: number, mm: number) => iso(utc(yy, mm + 1, 0))
  let from = iso(utc(y, m, 1)), to = monthEnd(y, m), k: PeriodKey = key
  if (key === 'prev') { from = iso(utc(y, m - 1, 1)); to = monthEnd(y, m - 1) }
  else if (key === 'fy') {
    const s = fyStartMonth(country) - 1, sy = m >= s ? y : y - 1
    from = iso(utc(sy, s, 1)); to = iso(utc(sy + 1, s, 0))
  } else if (key === 'custom') {
    if (valid(sp.from) && valid(sp.to) && sp.from! <= sp.to!) { from = sp.from!; to = sp.to! } else k = 'month'
  }
  const single = from.slice(0, 7) === to.slice(0, 7) && from.endsWith('-01') && to === monthEnd(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1)
  const fmt = (s: string) => new Date(s + 'T00:00:00Z').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
  const label = single ? new Date(from + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : `${fmt(from)} – ${fmt(to)}`
  return { key: k, from, to, label, isDefault: k === 'month', month: single ? from.slice(0, 7) : null, qs: k === 'month' ? '' : k === 'custom' ? `p=custom&from=${from}&to=${to}` : `p=${k}` }
}
