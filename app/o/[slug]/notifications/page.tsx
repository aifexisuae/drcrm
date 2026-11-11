import Link from 'next/link'
import { loadOrg, flash } from '@/lib/auth'
import { EVENT_TYPES } from '@/lib/permissions'
import { savePrefs, markAllRead } from './actions'

export default async function Notifications({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const { sb, user, org } = await loadOrg(slug, `/o/${slug}/notifications`)
  const [{ data: items }, { data: prefs }] = await Promise.all([
    sb.from('notifications').select('id,title,body,link,severity,read_at,created_at').eq('user_id', user.id).eq('org_id', org.id).order('created_at', { ascending: false }).limit(100),
    sb.from('notification_preferences').select('event_type,in_app,email').eq('user_id', user.id).eq('org_id', org.id),
  ])
  const pref = (t: string) => prefs?.find(p => p.event_type === t) ?? { in_app: true, email: false }
  return (
    <main>
      <h1>Notifications</h1>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <div className="split">
        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between' }}><h2>Inbox</h2>
            <form action={markAllRead.bind(null, slug)}><button className="btn sm" type="submit">Mark all read</button></form></div>
          {items?.length === 0 && <div className="empty">Nothing yet.</div>}
          {items?.map(n => (
            <div key={n.id} className={`it sev-${n.severity}${n.read_at ? '' : ' unread'}`}>
              <b>{n.link ? <Link href={`/o/${slug}${n.link}`}>{n.title}</Link> : n.title}</b>
              {n.body && <div className="sub">{n.body}</div>}
              <small>{new Date(n.created_at).toLocaleString()}</small>
            </div>
          ))}
        </div>
        <form className="card" action={savePrefs.bind(null, slug)}>
          <h2>Preferences</h2>
          <table><thead><tr><th>Event</th><th>In app</th><th>Email</th></tr></thead><tbody>
            {EVENT_TYPES.map(e => (
              <tr key={e.type}><td>{e.label}</td>
                <td><input type="checkbox" name={`in_${e.type}`} defaultChecked={pref(e.type).in_app} aria-label={`${e.label} in app`} /></td>
                <td><input type="checkbox" name={`em_${e.type}`} defaultChecked={pref(e.type).email} aria-label={`${e.label} by email`} /></td></tr>
            ))}
          </tbody></table>
          <button className="btn pri" type="submit">Save preferences</button>
        </form>
      </div>
    </main>
  )
}
