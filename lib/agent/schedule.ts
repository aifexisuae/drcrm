// The automatic check runs once a day. The time is set by the cron entry in vercel.json (UTC); the screen shows it in the time zone people work in.
// Mail is picked up "received today", so the check runs at the end of the working day, not at 7 in the morning.
export const AUTO_UTC = { hour: 18, minute: 0 } as const
export const AUTO_TZ = 'Asia/Kolkata'
export const AUTO_CRON = `${AUTO_UTC.minute} ${AUTO_UTC.hour} * * *`

/** The next time the daily check fires, after `from`. */
export function nextAutoRun(from = new Date()): Date {
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), AUTO_UTC.hour, AUTO_UTC.minute))
  return d.getTime() > from.getTime() ? d : new Date(d.getTime() + 86_400_000)
}

/** "23:30", the daily time in the working time zone. */
export function autoRunClock(): string {
  const d = new Date(Date.UTC(2026, 0, 15, AUTO_UTC.hour, AUTO_UTC.minute))
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: AUTO_TZ }).format(d)
}
