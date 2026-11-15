import { loadOrg, can, requirePerm, flash, back } from '@/lib/auth'
import { Submit } from '@/components/Submit'

async function verify(slug: string) {
  'use server'
  const path = `/o/${slug}/audit`
  const { sb, org } = await loadOrg(slug, path)
  const { data, error } = await sb.rpc('verify_audit_chain', { p_org: org.id })
  if (error) back(path, 'error', error.message)
  if (data === null || data === 0 || data === -1) back(path, 'ok', 'Audit chain verified: no tampering detected.')
  back(path, 'error', `Audit chain broken at entry ${data}.`)
}

export default async function Audit({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/audit`)
  requirePerm(ctx, 'audit.view')
  const { data: rows } = await ctx.sb.from('audit_log').select('id,actor_id,actor_kind,action,entity,entity_id,details,created_at').eq('org_id', ctx.org.id).order('id', { ascending: false }).limit(200)
  return (
    <main>
      <h1>Audit log</h1>
      <p className="sub">Append-only and hash-chained. Entries cannot be edited or deleted, even by administrators.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {can(ctx, 'audit.view') && <form action={verify.bind(null, slug)}><Submit className="btn">Verify chain integrity</Submit></form>}
      <div className="card scroll"><table>
        <thead><tr><th>#</th><th>When</th><th>Who</th><th>Action</th><th>Entity</th><th>Details</th></tr></thead>
        <tbody>{rows?.map(r => (
          <tr key={r.id}><td>{r.id}</td><td>{new Date(r.created_at).toLocaleString()}</td><td className="mono">{r.actor_kind}{r.actor_id ? ` ${String(r.actor_id).slice(0, 8)}` : ''}</td>
            <td>{r.action}</td><td>{r.entity}{r.entity_id ? ` ${String(r.entity_id).slice(0, 8)}` : ''}</td><td className="mono">{JSON.stringify(r.details).slice(0, 160)}</td></tr>
        ))}</tbody>
      </table></div>
    </main>
  )
}
