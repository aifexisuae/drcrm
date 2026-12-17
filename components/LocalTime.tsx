'use client'
import { APP_TZ } from '@/lib/format'

const OPTS: Intl.DateTimeFormatOptions = { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }
/** "13 Nov 2026, 17:45", the same style as the rest of the app. Shown in India time unless another zone is given. */
export const fmtDateTime = (ts: string, timeZone: string = APP_TZ) => new Date(ts).toLocaleString('en-GB', { ...OPTS, timeZone })

/** Shows a timestamp in India time (IST) for everyone, wherever their browser is set. The same text is produced on the server and in the browser. */
export function LocalTime({ ts }: { ts: string }) {
  return <time dateTime={ts}>{fmtDateTime(ts)} IST</time>
}
