import Link from 'next/link'
import { loadOrg, flash } from '@/lib/auth'
import { LocalTime } from '@/components/LocalTime'
import { markAllRead } from './actions'
import { Submit } from '@/components/Submit'

const SEV: Record<string, { cls: string; label: string }> = {
  critical: { cls: 'chip red', label: 'Critical' }, warning: { cls: 'chip amber', label: 'Needs attention' },
  success: { cls: 'chip green', label: 'Done' }, info: { cls: 'chip blue', label: 'Info' },
}

type Item = { id: string; title: string; body: string | null; link: string | null; severity: string; read_at: string | null; created_at: string }

export default async function Notifications({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const { sb, user, org } = await loadOrg(slug, `/o/${slug}/notifications`)
  const { data } = await sb.from('notifications').select('id,title,body,link,severity,read_at,created_at').eq('user_id', user.id).eq('org_id', org.id).order('created_at', { ascending: false }).limit(100)
  const items = (data ?? []) as Item[]
  const fresh = items.filter(i => !i.read_at)
  const earlier = items.filter(i => i.read_at)
  const row = (n: Item) => (
    <div key={n.id} className={`irow${n.read_at ? '' : ' unread'}`}>
      <span className="dot" aria-hidden="true" />
      <div className="imain">
        <div className="ititle">{n.link ? <Link href={`/o/${slug}${n.link}`}>{n.title}</Link> : n.title}</div>
        {n.body && <div className="ibody">{n.body}</div>}
      </div>
      <div className="iside">
        <span className={(SEV[n.severity] ?? SEV.info).cls}>{(SEV[n.severity] ?? SEV.info).label}</span>
        <span className="itime"><LocalTime ts={n.created_at} /></span>
      </div>
    </div>
  )
  return (
    <main>
      <h1>Notifications</h1>
      <p className="sub">Things that need you, or that you asked to hear about. Choose what you receive in <Link href={`/o/${slug}/settings`}>My settings</Link>.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <div className="card inbox">
        <div className="ihead">
          <h2>Inbox {fresh.length > 0 && <span className="chip blue">{fresh.length} new</span>}</h2>
          {fresh.length > 0 && <form action={markAllRead.bind(null, slug)}><Submit className="btn sm">Mark all read</Submit></form>}
        </div>
        {items.length === 0 && <div className="empty">You are all caught up.</div>}
        {fresh.length > 0 && <div className="grp-h">New</div>}
        {fresh.map(row)}
        {earlier.length > 0 && <div className="grp-h">Earlier</div>}
        {earlier.map(row)}
      </div>
    </main>
  )
}
