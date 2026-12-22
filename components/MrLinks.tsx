import Link from 'next/link'
import type { SupabaseClient } from '@supabase/supabase-js'
import { day, today } from '@/lib/format'
import { Submit } from '@/components/Submit'
import { addMrLink, endMrLink } from '@/app/o/[slug]/mr-links/actions'
import { MrPicker } from '@/components/MrPicker'
import type { MrOption } from '@/lib/mr-search'

/** "MRs" card on a product page or a doctor page: which MRs are linked, from when to when. The database refuses two MRs for one doctor and product at once. */
export async function MrLinks({ sb, orgId, slug, kind, ownerId, manage }: { sb: SupabaseClient; orgId: string; slug: string; kind: 'product' | 'doctor'; ownerId: string; manage: boolean }) {
  const table = kind === 'product' ? 'product_mrs' : 'doctor_mrs'
  const col = kind === 'product' ? 'product_id' : 'doctor_id'
  const [{ data: rows, error }, { data: mrs }, { data: hqRows }] = await Promise.all([
    sb.from(table).select('id,valid_from,valid_to,version,mr:mrs(id,code,name)').eq('org_id', orgId).eq(col, ownerId).order('valid_from', { ascending: false }),
    manage ? sb.from('mrs').select('id,code,name').eq('org_id', orgId).eq('active', true).order('name').limit(2000) : Promise.resolve({ data: [] as { id: string; code: string; name: string }[] }),
    sb.from('mr_hqs').select('mr_id,valid_to,hq:hq_cities(name)').eq('org_id', orgId).is('valid_to', null).limit(5000),
  ])
  if (error) return null
  const t = today()
  const hqOf = new Map<string, string[]>()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const h of (hqRows ?? []) as any[]) { const n = (Array.isArray(h.hq) ? h.hq[0] : h.hq)?.name; if (n) hqOf.set(h.mr_id, [...(hqOf.get(h.mr_id) ?? []), n]) }
  const options: MrOption[] = (mrs ?? []).map(m => ({ id: m.id, code: m.code, name: m.name, hqs: hqOf.get(m.id) ?? [] }))
  const what = kind === 'product' ? 'this product' : 'this doctor'
  return (
    <div className="card scroll" style={{ marginTop: 16 }}>
      <h2>MRs</h2>
      <p className="sub">{kind === 'product' ? 'The MRs who handle this product.' : 'The MRs who look after this doctor.'} A sale goes to the MR linked to both the doctor and the product on the sale date. {kind === 'doctor' ? 'One product can have only one MR for a doctor.' : 'A doctor cannot have two MRs who both handle the same product.'}</p>
      {!rows?.length ? <div className="empty">No MR linked to {what} yet.</div> : (
        <table>
          <thead><tr><th>Code</th><th>MR</th><th>HQ / Cities</th><th>From</th><th>To</th><th /></tr></thead>
          <tbody>
            {rows.map(r => {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const mr = (r as any).mr as { id: string; code: string; name: string } | null
              const ended = !!r.valid_to && (r.valid_to as string) < t
              return (
                <tr key={r.id}>
                  <td><span className="mono">{mr?.code ?? '—'}</span></td>
                  <td>{mr ? <Link href={`/o/${slug}/mrs/${mr.id}`}>{mr.name}</Link> : '—'}</td>
                  <td>{(mr && hqOf.get(mr.id)?.join(', ')) || <span className="muted">—</span>}</td>
                  <td>{day(r.valid_from as string)}</td>
                  <td>{r.valid_to ? day(r.valid_to as string) : <span className="chip green">Current</span>}</td>
                  <td>{manage && !r.valid_to && !ended && (
                    <form action={endMrLink.bind(null, slug)} className="row">
                      <input type="hidden" name="kind" value={kind} /><input type="hidden" name="owner_id" value={ownerId} /><input type="hidden" name="id" value={r.id} /><input type="hidden" name="expected_version" value={r.version} />
                      <input className="fld" name="valid_to" type="date" required defaultValue={t} aria-label="End date" />
                      <Submit className="btn sm">End</Submit>
                    </form>)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {manage && (
        <form action={addMrLink.bind(null, slug)} className="row" style={{ marginTop: 12 }}>
          <input type="hidden" name="kind" value={kind} /><input type="hidden" name="owner_id" value={ownerId} />
          <label className="lbl">Add MR<MrPicker options={options} /></label>
          <label className="lbl">From<input className="fld" name="valid_from" type="date" required defaultValue={t} /></label>
          <Submit className="btn pri auto">Add</Submit>
        </form>
      )}
      {manage && !mrs?.length && <p className="muted">Add MRs first under <Link href={`/o/${slug}/mrs`}>MRs</Link>.</p>}
    </div>
  )
}
