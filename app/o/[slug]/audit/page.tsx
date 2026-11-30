import { loadOrg, can, requirePerm, flash, back } from '@/lib/auth'
import { Submit } from '@/components/Submit'
import { LocalTime } from '@/components/LocalTime'
import { group, type AuditRow } from '@/lib/audit-format'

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
  const sp = await searchParams
  const f = flash(sp)
  const ctx = await loadOrg(slug, `/o/${slug}/audit`)
  requirePerm(ctx, 'audit.view')
  const who = ['people', 'system'].includes(sp.who) ? sp.who : ''
  let q = ctx.sb.from('audit_log').select('id,actor_id,actor_kind,action,entity,entity_id,details,created_at').eq('org_id', ctx.org.id).order('id', { ascending: false }).limit(400)
  if (who === 'people') q = q.neq('actor_kind', 'system')
  if (who === 'system') q = q.eq('actor_kind', 'system')
  const { data } = await q
  const rows = (data ?? []) as AuditRow[]
  const ids = [...new Set(rows.map(r => r.actor_id).filter(Boolean))] as string[]
  const { data: ppl } = ids.length ? await ctx.sb.from('profiles').select('id,full_name,email').in('id', ids) : { data: [] as { id: string; full_name: string | null; email: string }[] }
  const name = new Map((ppl ?? []).map(p => [p.id, p.full_name || p.email]))
  const who_ = (r: AuditRow) => r.actor_kind === 'system' ? 'System' : r.actor_kind === 'platform' ? 'Platform admin' : (r.actor_id ? name.get(r.actor_id) ?? 'A team member' : 'A team member')
  const groups = group(rows)
  return (
    <main>
      <h1>Audit log</h1>
      <p className="sub">A permanent record of changes: who did what, and when. Entries cannot be edited or deleted, even by administrators.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <div className="row" style={{ marginBottom: 16, alignItems: 'center' }}>
        <form className="auto row" method="get" style={{ alignItems: 'center' }}>
          <label className="lbl auto">Show
            <select className="fld" name="who" defaultValue={who}>
              <option value="">Everything</option><option value="people">Changes by people</option><option value="system">Automatic (system, agent)</option>
            </select></label>
          <button className="btn" type="submit" style={{ alignSelf: 'flex-end' }}>Apply</button>
        </form>
        {can(ctx, 'audit.view') && <form className="auto" action={verify.bind(null, slug)} style={{ marginLeft: 'auto' }}><Submit className="btn">Verify chain integrity</Submit></form>}
      </div>
      <div className="card listcard"><div className="scroll"><table>
        <thead><tr><th>When</th><th>Who</th><th>What happened</th></tr></thead>
        <tbody>
          {groups.length === 0 && <tr><td colSpan={3} className="empty">Nothing recorded yet.</td></tr>}
          {groups.map(g => (
            <tr key={g.first.id}>
              <td style={{ whiteSpace: 'nowrap' }}><LocalTime ts={g.first.created_at} /></td>
              <td>{who_(g.first)}</td>
              <td>
                {g.text}
                <details style={{ marginTop: 4 }}>
                  <summary style={{ cursor: 'pointer', color: 'var(--muted)', fontSize: 12.5 }}>Details</summary>
                  <small className="mono">#{g.count > 1 ? `${g.last.id}–${g.first.id}` : g.first.id} · {g.first.action} · {g.first.entity}{g.first.entity_id ? ` ${String(g.first.entity_id).slice(0, 8)}` : ''}</small>
                  <pre className="mono" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', margin: '4px 0 0', fontSize: 12 }}>{JSON.stringify(g.first.details, null, 1).slice(0, 1500)}</pre>
                </details>
              </td>
            </tr>
          ))}
        </tbody>
      </table></div></div>
      <p className="sub">Showing the latest {rows.length} entries{groups.length < rows.length ? `, folded into ${groups.length} lines` : ''}.</p>
    </main>
  )
}
