import Link from 'next/link'
import { notFound } from 'next/navigation'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { updateMember } from '../actions'
import { Submit } from '@/components/Submit'

export default async function MemberDetail({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug, id } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/team/${id}`)
  requirePerm(ctx, 'users.view')
  const manage = can(ctx, 'users.manage')
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound()
  const [{ data: m }, { data: roles }] = await Promise.all([
    ctx.sb.from('memberships').select('id,user_id,status,territory,role_id,profile:profiles!memberships_user_id_fkey(email,full_name)').eq('id', id).eq('org_id', ctx.org.id).maybeSingle(),
    ctx.sb.from('roles').select('id,name').eq('org_id', ctx.org.id).order('name'),
  ])
  if (!m) notFound()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pr = (m as any).profile
  const role = roles?.find(r => r.id === m.role_id)?.name
  return (
    <main>
      <p className="sub"><Link href={`/o/${slug}/team`}>← Team</Link></p>
      <h1>{pr?.full_name || pr?.email || m.user_id} <span className={m.status === 'active' ? 'chip green' : 'chip'}>{m.status}</span></h1>
      <p className="sub">{pr?.email}{role ? ` · ${role}` : ''}{m.territory ? ` · ${m.territory}` : ''}</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {manage && (
        <form className="card" action={updateMember.bind(null, slug)}>
          <h2>Access</h2>
          <input type="hidden" name="id" value={m.id} /><input type="hidden" name="from" value="detail" />
          <div className="row">
            <label className="lbl">Role<select className="fld" name="role_id" defaultValue={m.role_id}>{roles?.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
            <label className="lbl">Status<select className="fld" name="status" defaultValue={m.status}><option value="active">Active</option><option value="invited">Invited</option><option value="disabled">Disabled</option></select></label>
            <Submit className="btn pri auto">Save</Submit>
          </div>
        </form>
      )}
    </main>
  )
}
