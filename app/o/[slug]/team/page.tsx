import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { inviteUser, updateMember } from './actions'
import { Submit } from '@/components/Submit'

export default async function Team({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/team`)
  requirePerm(ctx, 'users.view')
  const manage = can(ctx, 'users.manage')
  const [{ data: members }, { data: roles }] = await Promise.all([
    ctx.sb.from('memberships').select('id,user_id,status,territory,role_id,profile:profiles!memberships_user_id_fkey(email,full_name)').eq('org_id', ctx.org.id).order('created_at'),
    ctx.sb.from('roles').select('id,name').eq('org_id', ctx.org.id).order('name'),
  ])
  return (
    <main>
      <h1>Team</h1>
      <p className="sub">People with access to {ctx.org.name}. Access follows the role you assign.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {manage && (
        <form className="card row" action={inviteUser.bind(null, slug)}>
          <label className="lbl">Email<input className="fld" type="email" name="email" required /></label>
          <label className="lbl">Role<select className="fld" name="role_id" required>{roles?.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
          <label className="lbl">Territory<input className="fld" name="territory" placeholder="optional" /></label>
          <Submit className="btn pri">Send invitation</Submit>
        </form>
      )}
      <div className="card scroll"><table>
        <thead><tr><th>User</th><th>Role</th><th>Status</th><th>Territory</th>{manage && <th />}</tr></thead>
        <tbody>
          {members?.map(m => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const pr = (m as any).profile
            return (
              <tr key={m.id}>
                <td>{pr?.full_name ? `${pr.full_name} · ` : ''}{pr?.email ?? m.user_id}</td>
                {manage ? (
                  <td colSpan={2}>
                    <form className="row" action={updateMember.bind(null, slug)}>
                      <input type="hidden" name="id" value={m.id} />
                      <select className="fld" name="role_id" defaultValue={m.role_id} aria-label="Role">{roles?.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
                      <select className="fld" name="status" defaultValue={m.status} aria-label="Status"><option value="active">active</option><option value="invited">invited</option><option value="disabled">disabled</option></select>
                      <Submit className="btn sm">Save</Submit>
                    </form>
                  </td>
                ) : (<><td>{roles?.find(r => r.id === m.role_id)?.name}</td><td><span className="chip">{m.status}</span></td></>)}
                <td>{m.territory ?? '—'}</td>{manage && <td />}
              </tr>
            )
          })}
        </tbody>
      </table></div>
    </main>
  )
}
