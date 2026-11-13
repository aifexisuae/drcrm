const TONES = 6
function tone(s: string) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % TONES }
export function initials(name: string) {
  const w = name.replace(/^(dr|mr|mrs|ms)\.?\s+/i, '').trim().split(/\s+/).filter(Boolean)
  return ((w[0]?.[0] ?? '?') + (w.length > 1 ? w[w.length - 1][0] : '')).toUpperCase()
}
export function Avatar({ name, size = 'md' }: { name: string; size?: 'sm' | 'md' }) {
  return <span className={`av av-${size} tone-${tone(name)}`} aria-hidden="true">{initials(name)}</span>
}
export function Tag({ children }: { children: string }) {
  return <span className={`tag tone-${tone(children)}`}>{children}</span>
}
export function Who({ label }: { label: string }) {
  if (!label || label === '—') return <span className="muted">—</span>
  return <span className="who"><Avatar name={label} size="sm" />{label.includes('@') ? label.split('@')[0] : label}</span>
}
export function Stat({ icon, label, value, color }: { icon: string; label: string; value: number | string; color: 'indigo' | 'green' | 'amber' | 'blue' | 'pink' }) {
  return (
    <div className="stat">
      <span className={`stat-ic c-${color}`}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={icon} /></svg></span>
      <div><div className="stat-l">{label}</div><div className="stat-v">{value}</div></div>
    </div>
  )
}
export const ICON = {
  doctor: 'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  check: 'M22 11.1V12a10 10 0 1 1-5.9-9.1M22 4 12 14l-3-3',
  pin: 'M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0zM12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  store: 'M3 9l1-5h16l1 5M4 9v11h16V9M9 20v-6h6v6M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0',
  truck: 'M1 3h15v13H1zM16 8h4l3 3v5h-7zM5.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM18.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
}
export function PinIcon() { return <svg className="pin" viewBox="0 0 24 24" aria-hidden="true"><path d={ICON.pin} /></svg> }
