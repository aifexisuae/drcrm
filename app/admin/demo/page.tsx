import { flash, requirePlatformAdmin } from '@/lib/auth'
import { LocalTime } from '@/components/LocalTime'
import { Submit } from '@/components/Submit'
import { DEMO_SECTIONS } from '@/lib/demo/public-sections'
import { addGuest, removeGuest } from './actions'

type Guest = { id: string; email: string; company: string; added_at: string; removed_at: string | null; verified_at: string | null; code_sent_at: string | null; mail_error: string | null; last_at: string | null; sections: Record<string, number> }

export default async function DemoGuests({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const f = flash(await searchParams)
  const { sb } = await requirePlatformAdmin()
  const { data, error } = await sb.rpc('platform_demo_list')
  const guests = (data ?? []) as Guest[]
  return (
    <main>
      <h1>Client demo</h1>
      <p className="sub">Only the people listed here can open the <a href="/demo" target="_blank" rel="noopener">demo page</a>. They enter their email, get a 6-digit code, and stay verified on that device until you remove them.</p>
      {(f.error || error) && <div className="flash error" role="alert">{f.error ?? error?.message}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <form className="card row" action={addGuest}>
        <label className="lbl">Email<input className="fld" name="email" type="email" required maxLength={254} /></label>
        <label className="lbl">Company<input className="fld" name="company" maxLength={120} /></label>
        <label className="perm"><input type="checkbox" name="invite" defaultChecked /> <span>Email them the link now</span></label>
        <Submit className="btn pri">Give access</Submit>
      </form>
      <div className="card scroll"><table>
        <thead><tr><th>Guest</th><th>Company</th><th style={{ minWidth: 110 }}>Added</th><th>Status</th><th>Videos opened</th><th>Last opened</th><th></th></tr></thead>
        <tbody>
          {guests.length === 0 && <tr><td colSpan={7} className="empty">Nobody has access yet.</td></tr>}
          {guests.map(g => {
            const seen = DEMO_SECTIONS.filter(s => g.sections[s.slug])
            return (
              <tr key={g.id}>
                <td>{g.email}</td><td>{g.company || '—'}</td><td><LocalTime ts={g.added_at} /></td>
                <td>{g.removed_at ? <span className="chip">Removed</span> : g.verified_at ? <span className="chip green">Verified</span> : <span className="chip amber">Not opened yet</span>}
                  {g.mail_error && !g.removed_at && <><br /><small>Code email failed: {g.mail_error}</small></>}</td>
                <td>{seen.length ? <>{seen.length} of {DEMO_SECTIONS.length}<br /><small>{seen.map(s => s.title).join(', ')}</small></> : '—'}</td>
                <td>{g.last_at ? <LocalTime ts={g.last_at} /> : '—'}</td>
                <td>{!g.removed_at && <form action={removeGuest.bind(null, g.id)}><Submit className="btn sm danger">Remove access</Submit></form>}</td>
              </tr>
            )
          })}
        </tbody>
      </table></div>
    </main>
  )
}
