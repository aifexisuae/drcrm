/** Team page: who is online and when they last logged in. Pure helpers, so they can be tested without a browser. */
export const ONLINE_WINDOW_MS = 5 * 60 * 1000
export const HEARTBEAT_MS = 2 * 60 * 1000

export type PresenceState = 'online' | 'recent' | 'away' | 'never'

/** online = active in the last 5 minutes. recent = within 7 days. away = longer. never = has not logged in. */
export function presenceState(lastSeen: string | null, lastLogin: string | null, now: number): PresenceState {
  const seen = lastSeen ? Date.parse(lastSeen) : NaN
  if (Number.isFinite(seen) && now - seen <= ONLINE_WINDOW_MS) return 'online'
  const last = Math.max(Number.isFinite(seen) ? seen : 0, lastLogin ? Date.parse(lastLogin) || 0 : 0)
  if (!last) return 'never'
  return now - last <= 7 * 86400000 ? 'recent' : 'away'
}

/** The most recent sign of life: the later of last activity and last login. */
export function lastActive(lastSeen: string | null, lastLogin: string | null): string | null {
  const a = lastSeen ? Date.parse(lastSeen) : 0, b = lastLogin ? Date.parse(lastLogin) : 0
  const m = Math.max(a || 0, b || 0)
  return m ? new Date(m).toISOString() : null
}

/** "just now", "3 hours ago", "13 days ago". */
export function ago(ts: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(ts)) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60); if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`
  const h = Math.round(m / 60); if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`
  const d = Math.round(h / 24); if (d < 60) return `${d} day${d === 1 ? '' : 's'} ago`
  const mo = Math.round(d / 30); return `${mo} months ago`
}
