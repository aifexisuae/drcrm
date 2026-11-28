import Link from 'next/link'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { createPharmacy, approveAllMappings } from './actions'
import { Avatar, Stat, ICON } from '@/components/ui'
import { Submit } from '@/components/Submit'

export default async function Pharmacies({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/pharmacies`)
  requirePerm(ctx, 'pharmacies.view')
  const manage = can(ctx, 'pharmacies.manage')
  // One page at a time with the search done by the database; the totals are counted, not read row by row.
  const sp = await searchParams
  const PAGE = 50, page = Math.max(0, (Number(sp.page) || 1) - 1)
  const term = String(sp.q ?? '').trim().replace(/[%,()*\\]/g, ' ').slice(0, 80)
  const cnt = (status: string, mine?: boolean) => {
    let q = ctx.sb.from('doctor_pharmacy_map').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id).eq('status', status)
    if (mine === true) q = q.eq('proposed_by', ctx.user.id); else if (mine === false) q = q.neq('proposed_by', ctx.user.id)
    return q
  }
  let pq = ctx.sb.from('pharmacies').select('id,code,registered_name,trading_name,address,city,tax_id_type,tax_id,active', { count: 'exact' }).eq('org_id', ctx.org.id)
  if (term) pq = pq.or(`registered_name.ilike.%${term}%,trading_name.ilike.%${term}%,code.ilike.%${term}%,tax_id.ilike.%${term}%`)
  const [{ data: rows, count: total }, { count: allCount }, { count: nApproved }, { count: nProposed }, { count: proposedByMe }, { count: proposedByOthers }] = await Promise.all([
    pq.order('code').order('id').range(page * PAGE, page * PAGE + PAGE - 1),
    ctx.sb.from('pharmacies').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id),
    cnt('approved'), cnt('proposed'), cnt('proposed', true), cnt('proposed', false),
  ])
  const ids = (rows ?? []).map(r => r.id)
  const approved: Record<string, number> = {}, proposed: Record<string, number> = {}, aliases: Record<string, number> = {}
  if (ids.length) {
    const [{ data: maps }, { data: als }] = await Promise.all([
      ctx.sb.from('doctor_pharmacy_map').select('pharmacy_id,status').eq('org_id', ctx.org.id).in('pharmacy_id', ids).limit(5000),
      ctx.sb.from('pharmacy_aliases').select('pharmacy_id').eq('org_id', ctx.org.id).in('pharmacy_id', ids).limit(5000),
    ])
    for (const m of maps ?? []) { if (m.status === 'approved') approved[m.pharmacy_id] = (approved[m.pharmacy_id] ?? 0) + 1; if (m.status === 'proposed') proposed[m.pharmacy_id] = (proposed[m.pharmacy_id] ?? 0) + 1 }
    for (const a of als ?? []) aliases[a.pharmacy_id] = (aliases[a.pharmacy_id] ?? 0) + 1
  }
  const canApprove = can(ctx, 'mappings.approve')
  const pages = Math.max(1, Math.ceil((total ?? 0) / PAGE))
  const link = (p: number) => `/o/${slug}/pharmacies?${term ? `q=${encodeURIComponent(term)}&` : ''}page=${p}`
  return (
    <main>
      <h1>Pharmacies</h1>
      <p className="sub">A pharmacy’s business counts for a doctor only after a second person approves the doctor–pharmacy mapping. Open a pharmacy to manage its aliases, distributors and doctors.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <div className="stats">
        <Stat icon={ICON.store} label="Pharmacies" value={allCount ?? 0} color="blue" />
        <Stat icon={ICON.check} label="Approved mappings" value={nApproved ?? 0} color="green" />
        <Stat icon={ICON.link} label="Awaiting approval" value={nProposed ?? 0} color="amber" />
      </div>
      {canApprove && ((proposedByOthers ?? 0) > 0 || (proposedByMe ?? 0) > 0) && (
        <form className="card" action={approveAllMappings.bind(null, slug)} style={{ marginBottom: 14 }}>
          <div className="row" style={{ alignItems: 'center' }}>
            <div>
              <b>{proposedByOthers ?? 0} mapping{(proposedByOthers ?? 0) === 1 ? '' : 's'} proposed by others {(proposedByOthers ?? 0) === 1 ? 'is' : 'are'} ready to approve.</b>
              {(proposedByMe ?? 0) > 0 && <div className="muted">{proposedByMe} you proposed yourself {(proposedByMe ?? 0) === 1 ? 'is' : 'are'} not included: a second person must approve {(proposedByMe ?? 0) === 1 ? 'it' : 'them'}.</div>}
            </div>
            {(proposedByOthers ?? 0) > 0 && <Submit className="btn pri auto">Approve all {proposedByOthers}</Submit>}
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
        <form method="get" className="row" style={{ marginBottom: 12 }}>
          <input className="fld" name="q" defaultValue={term} placeholder="Search name, code or tax ID" aria-label="Search pharmacies" />
          <button className="btn auto" type="submit">Search</button>
          {term && <Link className="btn auto" href={`/o/${slug}/pharmacies`}>Clear</Link>}
        </form>
        {!rows?.length ? <div className="empty">{term ? 'No pharmacy matches that search.' : 'No pharmacies yet.'}</div> : (
          <><div className="scroll"><table>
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
          </table></div>
          {pages > 1 && <p className="sub" style={{ marginTop: 12 }}>Page {page + 1} of {pages} · {total} pharmacies {page > 0 && <Link href={link(page)}>← Previous</Link>} {page + 1 < pages && <Link href={link(page + 2)}>Next →</Link>}</p>}</>
        )}
      </div>
    </main>
  )
}

export const maxDuration = 300
