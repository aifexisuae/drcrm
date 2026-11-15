import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requirePlatformAdmin, flash } from '@/lib/auth'
import { inviteOrgUser, setOrgStatus } from '../../actions'
import { Submit } from '@/components/Submit'

export default async function OrgAdmin({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { id } = await params
  const f = flash(await searchParams)
  const { sb } = await requirePlatformAdmin()
  const { data: orgs } = await sb.rpc('platform_org_stats')
  const o = (orgs ?? []).find((x: { org_id: string }) => x.org_id === id)
  if (!o) notFound()
  const next = o.status === 'active' ? 'suspended' : 'active'
  return (
    <main>
      <p><Link href="/admin">← Organisations</Link></p>
      <h1>{o.name}</h1>
      <p className="sub">{o.country} · plan {o.plan} · {o.active_members} active of {o.members} users · <span className="chip">{o.status}</span></p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <form className="card row" action={inviteOrgUser.bind(null, id)}>
        <label className="lbl">Email<input className="fld" type="email" name="email" required /></label>
        <label className="lbl">Role<select className="fld" name="role" defaultValue="Org Admin">
          {['Org Admin', 'Finance Manager', 'Compliance Officer', 'Sales Operations', 'Area Sales Manager', 'Medical Representative', 'Viewer'].map(r => <option key={r}>{r}</option>)}</select></label>
        <Submit className="btn pri">Invite user</Submit>
      </form>
      <form className="card" action={setOrgStatus.bind(null, id, next)}>
        <p className="sub">{o.status === 'active' ? 'Suspending locks every user of this organisation out immediately. Data is kept.' : 'Reactivating restores access for all members.'}</p>
        <Submit className={`btn ${o.status === 'active' ? 'danger' : 'pri'}`}>{o.status === 'active' ? 'Suspend organisation' : 'Reactivate organisation'}</Submit>
      </form>
    </main>
  )
}
