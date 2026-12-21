import { today } from '@/lib/format'

/** Month range from ?from=YYYY-MM&to=YYYY-MM. Default: the last six months including this one. */
export function perfRange(sp: Record<string, string | undefined>) {
  const ok = (s?: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s ?? '')
  const t = today() // YYYY-MM-DD in the app's time zone
  const cur = t.slice(0, 7)
  const shift = (ym: string, by: number) => { const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + by, 1)); return d.toISOString().slice(0, 7) }
  let from = ok(sp.from) ? sp.from! : shift(cur, -5)
  let to = ok(sp.to) ? sp.to! : cur
  if (from > to) [from, to] = [to, from]
  const last = new Date(Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)), 0)).toISOString().slice(0, 10)
  return { from, to, fromDate: `${from}-01`, toDate: last }
}

/** Every month label between two YYYY-MM values, inclusive. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = []
  let y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7))
  const ey = Number(to.slice(0, 4)), em = Number(to.slice(5, 7))
  while ((y < ey || (y === ey && m <= em)) && out.length < 60) { out.push(`${y}-${String(m).padStart(2, '0')}`); m += 1; if (m > 12) { m = 1; y += 1 } }
  return out
}

/** Achievement in percent: value against the value target when there is one, otherwise quantity against the quantity target. */
export function achievement(v: { value: number; quantity: number; targetValue: number | null; targetQty: number | null }): number | null {
  if (v.targetValue && v.targetValue > 0) return (v.value / v.targetValue) * 100
  if (v.targetQty && v.targetQty > 0) return (v.quantity / v.targetQty) * 100
  return null
}

/** Month on month growth in percent; null when there is nothing to compare with. */
export const growth = (last: number, prev: number): number | null => (prev > 0 ? ((last - prev) / prev) * 100 : null)

/** green at 100% or more, amber from 70%, red below 70%. */
export const band = (pct: number | null): 'g4' | 'g3' | 'g2' | 'g1' | '' => pct == null ? '' : pct >= 100 ? 'g4' : pct >= 90 ? 'g3' : pct >= 70 ? 'g2' : 'g1'

export const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const monthLabel = (ym: string) => `${MONTH_NAMES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(2, 4)}`
export const pct = (n: number | null, d = 0) => (n == null ? '—' : `${n.toFixed(d)}%`)
