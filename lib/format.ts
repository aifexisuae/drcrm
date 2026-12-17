/** The time zone the whole app shows dates and times in: the working time zone of its users (India). */
export const APP_TZ = 'Asia/Kolkata'

export function money(n: number | string | null | undefined, currency: string): string {
  const v = Number(n ?? 0)
  try {
    return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-GB', { style: 'currency', currency, maximumFractionDigits: 2 }).format(v)
  } catch {
    return `${currency} ${v.toFixed(2)}`
  }
}

/** For `date` columns (YYYY-MM-DD). */
export function day(d: string | null | undefined): string {
  if (!d) return '—'
  return new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
}

/** For `timestamptz` columns. */
export function when(ts: string | null | undefined): string {
  return ts ? new Date(ts).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: APP_TZ }) : '—'
}

export function chipClass(status: string): string {
  switch (status) {
    case 'approved': case 'active': return 'chip green'
    case 'pending': case 'proposed': return 'chip amber'
    case 'revoked': return 'chip red'
    default: return 'chip'
  }
}

/** Today's date (YYYY-MM-DD) in India, not in UTC, so early-morning entries get the right day. */
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: APP_TZ }).format(new Date())

/** A chemist's name for display: the distributor's trailing account code (e.g. ", 006224" or " 004135") is not part of the name and plays no part in matching, so it is not shown. */
export const chemistName = (s: string | null | undefined): string => (s ?? '').replace(/[\s,;-]*\b\d{4,}\s*$/, '').trim() || (s ?? '')
