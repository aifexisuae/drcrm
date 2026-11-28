'use client'
import { usePathname } from 'next/navigation'
import { NAV } from '@/lib/permissions'

/** The waiting screen: the organisation's own letter inside a turning ring, and the name of the page being opened. */
export function PageLoading() {
  const path = usePathname()
  const seg = '/' + (path.split('/')[3] ?? '')
  const item = NAV.find(n => (n.href || '/') === seg)
  const label = item ? `Opening ${item.label.toLowerCase()}…` : 'Loading…'
  return (
    <div className="pl" role="status" aria-live="polite">
      <div className="pl-skel" aria-hidden="true">
        {item ? <h1 style={{ margin: '0 0 14px' }}>{item.label}</h1> : <div className="skel" style={{ height: 30, width: '30%', marginBottom: 14 }} />}
        <div className="skel" style={{ height: 16, width: '60%', marginBottom: 10 }} />
        <div className="skel" style={{ height: 16, width: '45%', marginBottom: 26 }} />
        <div className="skel" style={{ height: 220 }} />
      </div>
      <div className="pl-mid">
        <div className="pl-ring"><span className="pl-logo" aria-hidden="true" /></div>
        <div className="pl-cap">{label}</div>
      </div>
    </div>
  )
}
