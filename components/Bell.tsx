'use client'
import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { supabaseBrowser } from '@/lib/supabase/client'
import { markAllRead } from '@/app/o/[slug]/notifications/actions'
import { fmtDateTime } from '@/components/LocalTime'

type N = { id: string; title: string; body: string; link: string | null; severity: string; read_at: string | null; created_at: string }

export function Bell({ userId, slug, initial }: { userId: string; slug: string; initial: N[] }) {
  const [items, setItems] = useState<N[]>(initial)
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const sb = supabaseBrowser()
    const ch = sb.channel(`notifications-${userId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` },
        (p) => setItems(prev => [p.new as N, ...prev].slice(0, 30)))
      .subscribe()
    return () => { void sb.removeChannel(ch) }
  }, [userId])

  useEffect(() => {
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])

  const unread = items.filter(i => !i.read_at).length
  return (
    <div className="bell" ref={box}>
      <button className="btn" onClick={() => setOpen(o => !o)} aria-label={`Notifications, ${unread} unread`} aria-expanded={open}>
        Alerts{unread > 0 && <span className="badge">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="pop" role="dialog" aria-label="Notifications">
          <div className="it" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong>Notifications</strong>
            <form action={async () => { await markAllRead(slug); setItems(i => i.map(x => ({ ...x, read_at: x.read_at ?? new Date().toISOString() }))) }}>
              <button className="btn sm" type="submit">Mark all read</button>
            </form>
          </div>
          {items.length === 0 && <div className="empty">You are all caught up.</div>}
          {items.map(n => (
            <div key={n.id} className={`it sev-${n.severity}${n.read_at ? '' : ' unread'}`}>
              <div style={{ fontWeight: 600 }}>{n.link ? <Link href={`/o/${slug}${n.link}`} onClick={() => setOpen(false)}>{n.title}</Link> : n.title}</div>
              {n.body && <div style={{ color: 'var(--muted)' }}>{n.body}</div>}
              <div style={{ color: 'var(--muted)', fontSize: 12 }}>{fmtDateTime(n.created_at)}</div>
            </div>
          ))}
          <div className="it"><Link href={`/o/${slug}/notifications`} onClick={() => setOpen(false)}>Open the full inbox</Link></div>
        </div>
      )}
    </div>
  )
}
