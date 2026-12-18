import { pageAllWaves } from '@/lib/parallel'
import { ChangeHistory } from '@/components/ChangeHistory'
import { VersionNote } from '@/components/VersionNote'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { people, nameOf } from '@/lib/members'
import { chipClass, day, today } from '@/lib/format'
import { addAlias, removeAlias, setChemistCode, linkDistributor, unlinkDistributor, proposeMapping, approveMapping, revokeMapping } from './actions'
import { Submit } from '@/components/Submit'
import { supabaseAdmin } from '@/lib/supabase/admin'

export default async function PharmacyDetail({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug, id } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/pharmacies/${id}`)
  requirePerm(ctx, 'pharmacies.view')
  const manage = can(ctx, 'pharmacies.manage')
  const approve = can(ctx, 'mappings.approve')
  const { data: ph } = await ctx.sb.from('pharmacies').select('*').eq('id', id).eq('org_id', ctx.org.id).maybeSingle()
  if (!ph) notFound()
  const [{ data: aliases }, { data: links }, { data: dists }, { data: maps }, { data: docs }, team, { data: prods }] = await Promise.all([
    ctx.sb.from('pharmacy_aliases').select('id,alias').eq('pharmacy_id', id).order('alias'),
    ctx.sb.from('pharmacy_distributors').select('distributor_id,distributor_code,version').eq('pharmacy_id', id),
    ctx.sb.from('distributors').select('id,name,active').eq('org_id', ctx.org.id).order('name'),
    ctx.sb.from('doctor_pharmacy_map').select('id,doctor_id,product_id,status,valid_from,valid_to,proposed_by,approved_by,note').eq('pharmacy_id', id).order('created_at', { ascending: false }),
    pageAllWaves<any>((a, b) => ctx.sb.from('doctors').select('id,code,name').eq('org_id', ctx.org.id).eq('active', true).order('name').order('id').range(a, b)).then(data => ({ data })),
    people(ctx),
    ctx.sb.from('products').select('id,code,name').eq('org_id', ctx.org.id).order('name'),
  ])
  // Names confirmed for one distributor (read with the service role: the viewer needs pharmacies.view, checked above).
  const { data: scoped } = await supabaseAdmin().from('chemist_mappings').select('id,distributor_id,raw_norm,evidence').eq('org_id', ctx.org.id).eq('pharmacy_id', id).eq('status', 'approved').order('raw_norm')
  const distName = new Map((dists ?? []).map(d => [d.id, d.name]))
  const codeVersion = new Map((links ?? []).map(l => [l.distributor_id, l.version as number]))
  const codeOf = new Map((links ?? []).map(l => [l.distributor_id, l.distributor_code ?? '']))
  const linked = new Set((links ?? []).map(l => l.distributor_id))
  const docName = (did: string) => { const d = docs?.find(x => x.id === did); return d ? `${d.name} (${d.code})` : did.slice(0, 8) }
  return (
    <main>
      <p className="sub"><Link href={`/o/${slug}/pharmacies`}>← All chemists</Link></p>
      <h1>{ph.registered_name}</h1>
      <p className="sub">{ph.code}{ph.trading_name ? ` · trades as ${ph.trading_name}` : ''}{ph.address ? ` · ${ph.address}` : ''}{ph.city ? ` · ${ph.city}` : ''}{ph.tax_id ? ` · ${ph.tax_id_type ?? ''} ${ph.tax_id}` : ''}</p>
      <VersionNote version={ph.version} at={ph.updated_at} />
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}

      <div className="card">
        <h2>Doctors</h2>
        <p className="sub">Business from this chemist is credited to a doctor only while an approved mapping is in effect. The person who proposes a mapping cannot approve it.</p>
        {manage && (
          <form className="row" action={proposeMapping.bind(null, slug, id)}>
            <label className="lbl">Doctor
              <select className="fld" name="doctor_id" required defaultValue="">
                <option value="" disabled>Choose…</option>
                {docs?.map(d => <option key={d.id} value={d.id}>{d.name} ({d.code})</option>)}
              </select>
            </label>
            <label className="lbl">Product (only if this chemist is shared)
              <select className="fld" name="product_id" defaultValue=""><option value="">All products</option>{prods?.map(x => <option key={x.id} value={x.id}>{x.name} ({x.code})</option>)}</select>
            </label>
            <label className="lbl">Effective from<input className="fld" type="date" name="valid_from" defaultValue={today()} required /></label>
            <label className="lbl">Note<input className="fld" name="note" placeholder="optional" /></label>
            <Submit className="btn pri auto">Propose mapping</Submit>
          </form>
        )}
        <div className="scroll" style={{ marginTop: 14 }}>
          {!maps?.length ? <div className="empty">No doctors mapped yet.</div> : (
            <table>
              <thead><tr><th>Doctor</th><th>Status</th><th>From</th><th>To</th><th>Proposed by</th><th>Approved by</th><th /></tr></thead>
              <tbody>
                {maps.map(m => (
                  <tr key={m.id}>
                    <td>{docName(m.doctor_id)}{m.product_id ? <><br /><small>Only: {prods?.find(x => x.id === m.product_id)?.name ?? 'one product'}</small></> : null}{m.note ? <><br /><small>{m.note}</small></> : null}</td>
                    <td><span className={chipClass(m.status)}>{m.status}</span></td>
                    <td>{day(m.valid_from)}</td><td>{day(m.valid_to)}</td>
                    <td>{nameOf(team, m.proposed_by)}</td><td>{nameOf(team, m.approved_by)}</td>
                    <td>
                      <div className="row">
                        {m.status === 'proposed' && approve && (
                          m.proposed_by === ctx.user.id
                            ? <small>You proposed this, so someone else must approve.</small>
                            : <form action={approveMapping.bind(null, slug, id)}><input type="hidden" name="id" value={m.id} /><Submit className="btn sm pri">Approve</Submit></form>
                        )}
                        {(m.status === 'proposed' || m.status === 'approved') && (manage || approve) && (
                          <form action={revokeMapping.bind(null, slug, id)}><input type="hidden" name="id" value={m.id} /><Submit className="btn sm danger">Revoke</Submit></form>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <div className="split">
        <div className="card l">
          <h2>Aliases</h2>
          <p className="sub">Other names this chemist appears under in distributor statements. Used for matching. A name tied to a distributor is used only on that distributor's statements.</p>
          {manage && (
            <form className="row" action={addAlias.bind(null, slug, id)}>
              <input className="fld" name="alias" placeholder="e.g. Apollo Chemist Koramangala" aria-label="Alias" required minLength={2} />
              <select className="fld" name="distributor_id" aria-label="Distributor" defaultValue="">
                <option value="">All distributors</option>
                {(dists ?? []).filter(d => d.active).map(d => <option key={d.id} value={d.id}>{d.name} only</option>)}
              </select>
              <Submit className="btn sm auto">Add</Submit>
            </form>
          )}
          {!aliases?.length && !scoped?.length ? <div className="empty">No aliases.</div> : (
            <table><tbody>
              {(scoped ?? []).map(s => (
                <tr key={'s' + s.id}><td>{String((s.evidence as { printed?: string } | null)?.printed ?? s.raw_norm)}</td><td><span className="chip">{distName.get(s.distributor_id) ?? 'Distributor'}</span></td>
                  {manage && <td><form action={removeAlias.bind(null, slug, id)}><input type="hidden" name="id" value={s.id} /><input type="hidden" name="scoped" value="1" /><Submit className="btn sm danger">Remove</Submit></form></td>}
                </tr>
              ))}
              {(aliases ?? []).map(a => (
                <tr key={a.id}><td>{a.alias}</td><td><span className="chip">All distributors</span></td>
                  {manage && <td><form action={removeAlias.bind(null, slug, id)}><input type="hidden" name="id" value={a.id} /><Submit className="btn sm danger">Remove</Submit></form></td>}
                </tr>
              ))}
            </tbody></table>
          )}
        </div>
        <div className="card r">
          <h2>Distributors</h2>
          <p className="sub">Distributors who supply this chemist.</p>
          {manage && (
            <form className="row" action={linkDistributor.bind(null, slug, id)}>
              <select className="fld" name="distributor_id" required defaultValue="" aria-label="Distributor">
                <option value="" disabled>Choose…</option>
                {dists?.filter(d => d.active && !linked.has(d.id)).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
              <input className="fld" name="distributor_code" placeholder="Distributor’s chemist code (optional)" aria-label="Chemist code" />
              <Submit className="btn sm auto">Link</Submit>
            </form>
          )}
          {linked.size === 0 ? <div className="empty">None linked.</div> : (
            <table><tbody>
              {dists?.filter(d => linked.has(d.id)).map(d => (
                <tr key={d.id}><td>{d.name}</td>
                  <td>{manage ? <form className="row" action={setChemistCode.bind(null, slug, id)}><input type="hidden" name="distributor_id" value={d.id} /><input type="hidden" name="expected_version" value={codeVersion.get(d.id) ?? 1} /><input className="fld" name="distributor_code" defaultValue={codeOf.get(d.id) ?? ''} placeholder="chemist code" aria-label={`Chemist code at ${d.name}`} /><Submit className="btn sm">Save</Submit></form> : <span className="mono">{codeOf.get(d.id) || '—'}</span>}</td>
                  {manage && <td><form action={unlinkDistributor.bind(null, slug, id)}><input type="hidden" name="distributor_id" value={d.id} /><Submit className="btn sm danger">Unlink</Submit></form></td>}
                </tr>
              ))}
            </tbody></table>
          )}
        </div>
      </div>
      <ChangeHistory sb={ctx.sb} orgId={ctx.org.id} entity="pharmacies" id={id} />
    </main>
  )
}

export const maxDuration = 300
