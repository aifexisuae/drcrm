import Link from 'next/link'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { Submit } from '@/components/Submit'
import { LiveSearch } from '@/components/LiveSearch'
import { addTerritory, setTerritoryActive } from './actions'

/** The list of allowed Territory values. Doctors pick from it; the bulk import checks against it. */
export default async function Territories({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const sp = await searchParams
  const f = flash(sp)
  const ctx = await loadOrg(slug, `/o/${slug}/territories`)
  requirePerm(ctx, 'doctors.view')
  const manage = can(ctx, 'doctors.manage')
  const PAGE = 100, page = Math.max(0, (Number(sp.page) || 1) - 1)
  const term = String(sp.q ?? '').trim().replace(/[%,()*\\]/g, ' ').slice(0, 80)
  let q = ctx.sb.from('territories').select('id,name,active,version', { count: 'exact' }).eq('org_id', ctx.org.id)
  for (const w of term.split(/\s+/).filter(Boolean).slice(0, 5)) q = q.ilike('name', `%${w}%`)
  const [{ data: rows, count: total }, { count: all }, { count: on }] = await Promise.all([
    q.order('name').range(page * PAGE, page * PAGE + PAGE - 1),
    ctx.sb.from('territories').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id),
    ctx.sb.from('territories').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id).eq('active', true),
  ])
  const pages = Math.max(1, Math.ceil((total ?? 0) / PAGE))
  const link = (p: number) => `/o/${slug}/territories?${term ? `q=${encodeURIComponent(term)}&` : ''}page=${p}`
  return (
    <main>
      <h1>Territories</h1>
      <p className="sub">The allowed Territory values for doctors. When a doctor is added, edited or bulk imported, the Territory must be one of these. {all ?? 0} in the list, {on ?? 0} switched on.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {manage && (
        <details className="add">
          <summary className="btn pri">+ Add Territory</summary>
          <form className="card" action={addTerritory.bind(null, slug)}>
            <h2>Add a Territory</h2>
            <div className="row">
              <label className="lbl">Name<input className="fld" name="name" required maxLength={80} /></label>
              <Submit className="btn pri auto">Add</Submit>
            </div>
            <p className="muted" style={{ marginTop: 10 }}>Have a whole list? Upload it in <Link href={`/o/${slug}/import`}>Bulk import</Link> (choose “Territories”).</p>
          </form>
        </details>
      )}
      <div className="card listcard">
        <LiveSearch base={`/o/${slug}/territories`} q={term} placeholder="Search Territory" label="Search Territory" />
        {!rows?.length ? <div className="empty">{term ? 'No Territory matches that search.' : <>The list is empty. Add the first one{manage ? ' above, or upload your list in Bulk import' : ''}.</>}</div> : (
          <>
            <div className="scroll">
              <table>
                <thead><tr><th>Territory</th><th>Doctors</th><th>Status</th>{manage && <th />}</tr></thead>
                <tbody>
                  {rows.map(r => (
                    <tr key={r.id}>
                      <td>{r.name}</td>
                      <td><Link href={`/o/${slug}/doctors?territory=${encodeURIComponent(r.name)}`}>View doctors</Link></td>
                      <td><span className={r.active ? 'chip green' : 'chip'}>{r.active ? 'On' : 'Off'}</span></td>
                      {manage && (
                        <td>
                          <form action={setTerritoryActive.bind(null, slug)}>
                            <input type="hidden" name="id" value={r.id} /><input type="hidden" name="expected_version" value={r.version} /><input type="hidden" name="active" value={String(!r.active)} />
                            <Submit className="btn sm">{r.active ? 'Switch off' : 'Switch on'}</Submit>
                          </form>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pages > 1 && <p className="sub" style={{ marginTop: 12 }}>Page {page + 1} of {pages} · {total} entries {page > 0 && <Link href={link(page)}>← Previous</Link>} {page + 1 < pages && <Link href={link(page + 2)}>Next →</Link>}</p>}
          </>
        )}
      </div>
    </main>
  )
}
