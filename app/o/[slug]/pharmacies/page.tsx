import { pageAllWaves } from '@/lib/parallel'
import Link from 'next/link'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { createPharmacy, approveAllMappings } from './actions'
import { Avatar, Stat, ICON } from '@/components/ui'
import { TableSearch } from '@/components/TableSearch'
import { Submit } from '@/components/Submit'

export default async function Pharmacies({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/pharmacies`)
  requirePerm(ctx, 'pharmacies.view')
  const manage = can(ctx, 'pharmacies.manage')
  const [{ data: rows }, { data: maps }, { data: als }] = await Promise.all([
    pageAllWaves<any>((a, b) => ctx.sb.from('pharmacies').select('id,code,registered_name,trading_name,address,city,tax_id_type,tax_id,active').eq('org_id', ctx.org.id).order('code').order('id').range(a, b)).then(data => ({ data })),
    pageAllWaves<any>((a, b) => ctx.sb.from('doctor_pharmacy_map').select('pharmacy_id,status,proposed_by').eq('org_id', ctx.org.id).order('id').range(a, b)).then(data => ({ data })),
    ctx.sb.from('pharmacy_aliases').select('pharmacy_id').eq('org_id', ctx.org.id),
  ])
  const approved: Record<string, number> = {}
  const proposed: Record<string, number> = {}
  for (const m of maps ?? []) {
    if (m.status === 'approved') approved[m.pharmacy_id] = (approved[m.pharmacy_id] ?? 0) + 1
    if (m.status === 'proposed') proposed[m.pharmacy_id] = (proposed[m.pharmacy_id] ?? 0) + 1
  }
  const canApprove = can(ctx, 'mappings.approve')
  const proposedByMe = (maps ?? []).filter(m => m.status === 'proposed' && m.proposed_by === ctx.user.id).length
  const proposedByOthers = (maps ?? []).filter(m => m.status === 'proposed' && m.proposed_by !== ctx.user.id).length
  const aliases: Record<string, number> = {}
  for (const a of als ?? []) aliases[a.pharmacy_id] = (aliases[a.pharmacy_id] ?? 0) + 1
  return (
    <main>
      <h1>Pharmacies</h1>
      <p className="sub">A pharmacy’s business counts for a doctor only after a second person approves the doctor–pharmacy mapping. Open a pharmacy to manage its aliases, distributors and doctors.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <div className="stats">
        <Stat icon={ICON.store} label="Pharmacies" value={rows?.length ?? 0} color="blue" />
        <Stat icon={ICON.check} label="Approved mappings" value={Object.values(approved).reduce((a, b) => a + b, 0)} color="green" />
        <Stat icon={ICON.link} label="Awaiting approval" value={Object.values(proposed).reduce((a, b) => a + b, 0)} color="amber" />
      </div>
      {canApprove && (proposedByOthers > 0 || proposedByMe > 0) && (
        <form className="card" action={approveAllMappings.bind(null, slug)} style={{ marginBottom: 14 }}>
          <div className="row" style={{ alignItems: 'center' }}>
            <div>
              <b>{proposedByOthers} mapping{proposedByOthers === 1 ? '' : 's'} proposed by others {proposedByOthers === 1 ? 'is' : 'are'} ready to approve.</b>
              {proposedByMe > 0 && <div className="muted">{proposedByMe} you proposed yourself {proposedByMe === 1 ? 'is' : 'are'} not included: a second person must approve {proposedByMe === 1 ? 'it' : 'them'}.</div>}
            </div>
            {proposedByOthers > 0 && <Submit className="btn pri auto">Approve all {proposedByOthers}</Submit>}
          </div>
        </form>
      )}
      {manage && (
        <details className="add"><summary className="btn pri">+ Add pharmacy</summary>
        <form className="card" action={createPharmacy.bind(null, slug)}>
          <h2>Add a pharmacy</h2>
          <div className="row">
            <label className="lbl">Registered name<input className="fld" name="registered_name" required minLength={2} /></label>
            <label className="lbl">Trading name<input className="fld" name="trading_name" placeholder="optional" /></label>
            <label className="lbl">Code<input className="fld" name="code" placeholder="auto (PH-0001)" /></label>
          </div>
          <div className="row" style={{ marginTop: 14 }}>
            <label className="lbl">Address<input className="fld" name="address" placeholder="optional" /></label>
            <label className="lbl">Tax ID type<input className="fld" name="tax_id_type" placeholder="GSTIN" /></label>
            <label className="lbl">Tax ID<input className="fld" name="tax_id" placeholder="optional, best for matching" /></label>
            <Submit className="btn pri auto">Add pharmacy</Submit>
          </div>
        </form>
        </details>
      )}
      <div className="card listcard">
        {!rows?.length ? <div className="empty">No pharmacies yet.</div> : (
          <><TableSearch placeholder="Search name, code or tax ID" /><div className="scroll"><table>
            <thead><tr><th>Pharmacy</th><th>Tax ID</th><th>Aliases</th><th>Doctors</th><th /></tr></thead>
            <tbody>
              {rows.map(p => (
                <tr key={p.id}>
                  <td><div className="ent"><Avatar name={p.registered_name} /><div>
                    <div className="ent-n">{p.registered_name}{!p.active && <> <span className="chip">inactive</span></>}</div>
                    <div className="ent-s"><span className="mono">{p.code}</span>{p.trading_name ? <span className="muted">{p.trading_name}</span> : null}</div>
                  </div></div></td>
                  <td className="mono">{p.tax_id ? `${p.tax_id_type ?? ''} ${p.tax_id}` : '—'}</td>
                  <td>{aliases[p.id] ?? 0}</td>
                  <td>
                    {approved[p.id] ?? 0} approved
                    {proposed[p.id] ? <> · <span className="chip amber">{proposed[p.id]} awaiting approval</span></> : null}
                  </td>
                  <td><Link className="btn sm" href={`/o/${slug}/pharmacies/${p.id}`}>Open</Link></td>
                </tr>
              ))}
            </tbody>
          </table></div></>
        )}
      </div>
    </main>
  )
}

export const maxDuration = 300
