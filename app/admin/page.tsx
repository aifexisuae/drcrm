import Link from 'next/link'
import { requirePlatformAdmin, flash } from '@/lib/auth'
import { createOrg } from './actions'
import { Submit } from '@/components/Submit'

export default async function Admin({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const f = flash(await searchParams)
  const { sb } = await requirePlatformAdmin()
  const { data: orgs } = await sb.rpc('platform_org_stats')
  return (
    <main>
      <h1>Organisations</h1>
      <p className="sub">Onboard a pharmaceutical company, then invite its first Org Admin. The platform team cannot see an organisation’s business data.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <form className="card row" action={createOrg}>
        <label className="lbl">Company name<input className="fld" name="name" required minLength={2} /></label>
        <label className="lbl">URL slug<input className="fld" name="slug" required pattern="[a-z0-9][a-z0-9\-]{1,38}[a-z0-9]" placeholder="nemus" /></label>
        <label className="lbl">Country<input className="fld" name="country" defaultValue="AE" maxLength={2} required /></label>
        <label className="lbl">Currency<input className="fld" name="currency" defaultValue="AED" maxLength={3} required /></label>
        <label className="lbl">Plan<input className="fld" name="plan" defaultValue="pilot" required /></label>
        <Submit className="btn pri">Create organisation</Submit>
      </form>
      <div className="card scroll"><table>
        <thead><tr><th>Name</th><th>Country</th><th>Plan</th><th>Users</th><th>Status</th><th /></tr></thead>
        <tbody>
          {orgs?.length === 0 && <tr><td colSpan={6} className="empty">No organisations yet.</td></tr>}
          {orgs?.map((o: { org_id: string; name: string; slug: string; country: string; plan: string; active_members: number; members: number; status: string }) => (
            <tr key={o.org_id}><td>{o.name} <small className="mono">{o.slug}</small></td><td>{o.country}</td><td>{o.plan}</td><td>{o.active_members}/{o.members}</td>
              <td><span className="chip">{o.status}</span></td><td><Link className="btn sm" href={`/admin/orgs/${o.org_id}`}>Manage</Link></td></tr>
          ))}
        </tbody>
      </table></div>
    </main>
  )
}
