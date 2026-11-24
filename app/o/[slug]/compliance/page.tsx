import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { people, nameOf } from '@/lib/members'
import { when } from '@/lib/format'
import { createPack, approvePack, retirePack } from './actions'
import { Submit } from '@/components/Submit'

export default async function Compliance({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/compliance`)
  requirePerm(ctx, 'compliance.view')
  const manage = can(ctx, 'compliance.manage'), approve = can(ctx, 'compliance.approve')
  const [{ data: rows }, { data: docs }, team] = await Promise.all([
    ctx.sb.from('country_rule_packs').select('*').eq('org_id', ctx.org.id).order('country').order('version', { ascending: false }),
    ctx.sb.from('doctors').select('country').eq('org_id', ctx.org.id),
    people(ctx),
  ])
  const countries = [...new Set((docs ?? []).map(d => d.country as string))].sort()
  const approved = new Set((rows ?? []).filter(r => r.status === 'approved').map(r => r.country as string))
  return (
    <main>
      <h1>Compliance rule packs</h1>
      <p className="sub">A settlement cannot be approved for payment until the doctor’s country has an approved rule pack. Record the legal or policy basis that Nemus’s legal / compliance team has signed off on. Payments to healthcare professionals are regulated differently in each country, so get sign-off before the first real payment.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}

      <div className="card">
        <h2>Coverage</h2>
        {!countries.length ? <div className="empty">No doctors registered yet.</div> : (
          <p>{countries.map(c => <span key={c} className={approved.has(c) ? 'chip green' : 'chip red'} style={{ marginRight: 8 }}>{c}: {approved.has(c) ? 'approved' : 'no approved pack'}</span>)}</p>
        )}
      </div>

      {manage && (
        <form className="card" action={createPack.bind(null, slug)}>
          <h2>Draft a rule pack</h2>
          <div className="row">
            <label className="lbl">Country (2 letters)<input className="fld" name="country" maxLength={2} required placeholder="IN" defaultValue={ctx.org.country} /></label>
            <label className="lbl">Legal / policy reference<input className="fld" name="reference" required placeholder="e.g. UCPMP 2024 + legal opinion dated …" /></label>
            <label className="lbl">Max commitment % (optional)<input className="fld" name="max_percentage" type="number" step="0.001" min="0.001" max="100" /></label>
          </div>
          <div className="row" style={{ marginTop: 14 }}>
            <label className="lbl">Note<input className="fld" name="note" maxLength={400} /></label>
            <Submit className="btn pri auto">Save draft</Submit>
          </div>
        </form>
      )}

      <div className="card scroll">
        <h2>Packs</h2>
        {!rows?.length ? <div className="empty">No rule packs yet.</div> : (
          <table>
            <thead><tr><th>Country</th><th>Version</th><th>Reference</th><th>Cap</th><th>Status</th><th>Drafted by</th><th>Approved by</th><th /></tr></thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id}>
                  <td>{r.country}</td><td>v{r.version}<br /><small>{when(r.created_at)}</small></td>
                  <td>{(r.config as { reference?: string })?.reference ?? '—'}{r.note && <><br /><small>{r.note}</small></>}</td>
                  <td>{(r.config as { max_percentage?: number })?.max_percentage ? `${(r.config as { max_percentage: number }).max_percentage}%` : '—'}</td>
                  <td><span className={r.status === 'approved' ? 'chip green' : r.status === 'draft' ? 'chip amber' : 'chip'}>{r.status}</span></td>
                  <td>{nameOf(team, r.created_by)}</td><td>{nameOf(team, r.approved_by)}</td>
                  <td>
                    {r.status === 'draft' && approve && (r.created_by === ctx.user.id
                      ? <small>You drafted this, so someone else must approve.</small>
                      : <form action={approvePack.bind(null, slug)}><input type="hidden" name="id" value={r.id} /><Submit className="btn sm pri">Approve</Submit></form>)}
                    {r.status === 'approved' && approve && <form action={retirePack.bind(null, slug)}><input type="hidden" name="id" value={r.id} /><Submit className="btn sm">Retire</Submit></form>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </main>
  )
}

export const maxDuration = 300
