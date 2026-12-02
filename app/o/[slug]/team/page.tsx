import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { inviteUser, resendAccess } from './actions'
import { Submit } from '@/components/Submit'
import { TeamList, type TeamRow } from './TeamList'

export default async function Team({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/team`)
  requirePerm(ctx, 'users.view')
  const manage = can(ctx, 'users.manage')
  const [{ data: members }, { data: roles }, { data: pres }] = await Promise.all([
    ctx.sb.from('memberships').select('id,user_id,status,territory,role_id,created_at,profile:profiles!memberships_user_id_fkey(email,full_name)').eq('org_id', ctx.org.id).order('created_at'),
    ctx.sb.from('roles').select('id,name').eq('org_id', ctx.org.id).order('name'),
    // Empty unless the caller has users.manage: presence is staff activity data.
    manage ? ctx.sb.rpc('team_presence', { p_org: ctx.org.id }) : Promise.resolve({ data: [] as { user_id: string; last_seen_at: string | null; last_login_at: string | null }[] }),
  ])
  type Pres = { user_id: string; last_seen_at: string | null; last_login_at: string | null }
  const seen = new Map(((pres ?? []) as Pres[]).map(p => [p.user_id, p] as const))
  const rows: TeamRow[] = (members ?? []).map(m => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pr = (m as any).profile
    const p = seen.get(m.user_id)
    return { id: m.id, name: pr?.full_name ?? '', email: pr?.email ?? m.user_id, role: roles?.find(r => r.id === m.role_id)?.name ?? '', status: m.status, territory: m.territory ?? null, invitedAt: m.created_at, lastSeen: p?.last_seen_at ?? null, lastLogin: p?.last_login_at ?? null }
  })
  return (
    <main>
      <h1>Team</h1>
      <p className="sub">People with access to {ctx.org.name}. Access follows the role you assign.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {manage && (
        <details className="card" style={{ padding: '14px 22px' }}>
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Invite a member</summary>
          <form className="tm-invite" style={{ marginTop: 14 }} action={inviteUser.bind(null, slug)}>
            <label className="lbl">Email<input className="fld" type="email" name="email" required /></label>
            <label className="lbl">Role<select className="fld" name="role_id" required>{roles?.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
            <label className="lbl">Territory<input className="fld" name="territory" placeholder="optional" /></label>
            <Submit className="btn pri">Send invitation</Submit>
          </form>
        </details>
      )}
      <TeamList rows={rows} slug={slug} manage={manage} showPresence={manage} serverNow={Date.now()} resend={resendAccess.bind(null, slug)} />
    </main>
  )
}
