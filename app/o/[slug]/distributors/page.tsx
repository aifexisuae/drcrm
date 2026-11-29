import Link from 'next/link'
import { Avatar } from '@/components/ui'
import { TableSearch } from '@/components/TableSearch'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { createDistributor } from './actions'
import { Submit } from '@/components/Submit'

export default async function Distributors({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/distributors`)
  requirePerm(ctx, 'distributors.view')
  const manage = can(ctx, 'distributors.manage')
  const { data: rows } = await ctx.sb.from('distributors').select('id,name,country,tax_id_type,tax_id,active,aliases').eq('org_id', ctx.org.id).order('name')
  return (
    <main>
      <h1>Distributors</h1>
      <p className="sub">Distributors who send stock and sales statements. Each pharmacy is linked to the distributors that supply it.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {manage && (
        <form className="card" action={createDistributor.bind(null, slug)}>
          <h2>Add a distributor</h2>
          <div className="row">
            <label className="lbl">Name<input className="fld" name="name" required minLength={2} /></label>
            <label className="lbl">Country<input className="fld" name="country" defaultValue={ctx.org.country} maxLength={2} /></label>
            <label className="lbl">Tax ID type<input className="fld" name="tax_id_type" placeholder="GSTIN" /></label>
            <label className="lbl">Tax ID<input className="fld" name="tax_id" placeholder="optional" /></label>
            <label className="lbl">Other names (separate with ;)<input className="fld" name="aliases" placeholder="as printed on statements, e.g. RSM Pharma Private Limited" /></label>
            <Submit className="btn pri auto">Add distributor</Submit>
          </div>
        </form>
      )}
      <div className="card listcard">
        {!rows?.length ? <div className="empty">No distributors yet.</div> : (
          <><TableSearch placeholder="Search distributor" /><div className="scroll"><table>
            <thead><tr><th>Distributor</th><th>Country</th><th>Tax ID</th><th>Other names</th><th>Status</th></tr></thead>
            <tbody>
              {rows.map(d => (
                <tr key={d.id}>
                  <td><div className="ent"><Avatar name={d.name} /><div className="ent-n"><Link href={`/o/${slug}/distributors/${d.id}`}>{d.name}</Link></div></div></td><td>{d.country}</td><td className="mono">{d.tax_id ? `${d.tax_id_type ?? ''} ${d.tax_id}` : '—'}</td>
                  <td>{(d.aliases ?? []).join('; ') || '—'}</td>
                  <td><span className={d.active ? 'chip green' : 'chip'}>{d.active ? 'active' : 'inactive'}</span></td>
                </tr>
              ))}
            </tbody>
          </table></div></>
        )}
      </div>
    </main>
  )
}
