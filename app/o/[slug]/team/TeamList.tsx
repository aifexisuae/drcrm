'use client'
import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { Submit } from '@/components/Submit'
import { fmtDateTime } from '@/components/LocalTime'
import { presenceState, lastActive, ago, type PresenceState } from '@/lib/presence'

export type TeamRow = { id: string; name: string; email: string; role: string; status: string; territory: string | null; invitedAt: string; lastSeen: string | null; lastLogin: string | null }
type Filter = 'all' | 'online' | 'invited' | 'stale'

const TINTS: [string, string][] = [['#eef2ff', '#3730a3'], ['#dcfce7', '#166534'], ['#fef3c7', '#92400e'], ['#fce7f3', '#9d174d'], ['#dbeafe', '#1e40af'], ['#ffedd5', '#9a3412'], ['#ede9fe', '#5b21b6'], ['#ccfbf1', '#115e59']]
const tint = (s: string) => TINTS[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % TINTS.length]
const initials = (n: string) => n.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('') || '?'

/** The Team table. `showPresence` is false for people who may not see others' activity. `serverNow` keeps the first render identical on server and browser. */
export function TeamList({ rows, slug, manage, showPresence, serverNow, resend }: {
  rows: TeamRow[]; slug: string; manage: boolean; showPresence: boolean; serverNow: number; resend: (membershipId: string) => Promise<void>
}) {
  const [now, setNow] = useState(serverNow)
  const [mounted, setMounted] = useState(false)
  const [f, setF] = useState<Filter>('all')
  const [q, setQ] = useState('')
  useEffect(() => { setMounted(true); setNow(Date.now()); const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t) }, [])

  const info = useMemo(() => rows.map(r => ({ r, st: (r.status === 'invited' && !r.lastLogin && !r.lastSeen ? 'never' : presenceState(r.lastSeen, r.lastLogin, now)) as PresenceState })), [rows, now])
  const online = info.filter(x => x.st === 'online').length
  const day = info.filter(x => { const a = lastActive(x.r.lastSeen, x.r.lastLogin); return a && now - Date.parse(a) <= 86400000 }).length
  const invited = rows.filter(r => r.status === 'invited').length
  const shown = info.filter(({ r, st }) => {
    if (f === 'online' && st !== 'online') return false
    if (f === 'invited' && r.status !== 'invited') return false
    if (f === 'stale' && st !== 'away') return false
    const s = q.trim().toLowerCase()
    return !s || `${r.name} ${r.email} ${r.role} ${r.territory ?? ''}`.toLowerCase().includes(s)
  })
  const abs = (ts: string) => mounted ? fmtDateTime(ts) : fmtDateTime(ts, 'UTC') + ' UTC'

  return (
    <>
      <div className="tm-stats">
        <div className="tm-stat"><b>{rows.length}</b><span>Members</span></div>
        {showPresence && <div className="tm-stat live"><b>{online}</b><span>Online now</span></div>}
        {showPresence && <div className="tm-stat"><b>{day}</b><span>Active in the last 24 hours</span></div>}
        <div className="tm-stat"><b>{invited}</b><span>Invited, not joined</span></div>
      </div>
      <div className="tm-bar">
        <button type="button" className={`tm-pill${f === 'all' ? ' on' : ''}`} onClick={() => setF('all')}>All</button>
        {showPresence && <button type="button" className={`tm-pill${f === 'online' ? ' on' : ''}`} onClick={() => setF('online')}>Online now</button>}
        <button type="button" className={`tm-pill${f === 'invited' ? ' on' : ''}`} onClick={() => setF('invited')}>Invited</button>
        {showPresence && <button type="button" className={`tm-pill${f === 'stale' ? ' on' : ''}`} onClick={() => setF('stale')}>Not seen in 7+ days</button>}
        <input className="fld" type="search" placeholder="Search name, email, role or territory" aria-label="Search the team" value={q} onChange={e => setQ(e.target.value)} />
      </div>
      <div className="tm-list">
        <div className="tm-row hd"><span>Member</span><span>Role</span><span>Territory</span><span>{showPresence ? 'Last login' : 'Status'}</span><span /></div>
        {shown.length === 0 && <div className="tm-empty">No one matches this filter.</div>}
        {shown.map(({ r, st }) => {
          const [bg, fg] = tint(r.name || r.email)
          const act = lastActive(r.lastSeen, r.lastLogin)
          return (
            <div className="tm-row" key={r.id}>
              <Link className="tm-who" href={`/o/${slug}/team/${r.id}`}>
                <span className="tm-av" style={{ background: bg, color: fg }}>{initials(r.name || r.email)}{showPresence && st === 'online' && <i title="Online now" />}</span>
                <span style={{ minWidth: 0 }}><div className="tm-nm">{r.name || r.email}</div>{r.name && <div className="tm-em">{r.email}</div>}</span>
              </Link>
              <div><span className="tm-role">{r.role || '—'}</span></div>
              <div>{r.territory ?? '—'}</div>
              <div>
                {!showPresence
                  ? <span className={r.status === 'active' ? 'chip green' : 'chip'}>{r.status}</span>
                  : r.status === 'disabled' ? <><span className="chip red">disabled</span>{act && <div className="tm-sub">Last seen {ago(act, now)}</div>}</>
                  : st === 'online' ? <span className="tm-on">Online now</span>
                  : st === 'never' ? <><span className="tm-never">Never logged in</span><div className="tm-sub">{r.status === 'invited' ? `Invited ${ago(r.invitedAt, now)}` : 'No sign-in recorded'}</div></>
                  : <><div title={act ?? ''}>{abs(act!)}</div><div className="tm-sub">{ago(act!, now)}</div></>}
              </div>
              <div>
                <details className="tm-menu">
                  <summary aria-label={`Actions for ${r.name || r.email}`}>⋯</summary>
                  <div className="tm-pop">
                    <Link href={`/o/${slug}/team/${r.id}`}>Open member</Link>
                    {manage && r.status !== 'disabled' && <form action={resend.bind(null, r.id)}><Submit className="btn sm">{r.status === 'invited' ? 'Resend invitation' : 'Send password link'}</Submit></form>}
                  </div>
                </details>
              </div>
            </div>
          )
        })}
      </div>
      {showPresence && <p className="sub" style={{ marginTop: 10 }}>Online means active in the last 5 minutes. Times show in your own time zone.</p>}
    </>
  )
}
