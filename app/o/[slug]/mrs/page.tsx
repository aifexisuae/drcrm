import Link from 'next/link'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { day } from '@/lib/format'
import { Submit } from '@/components/Submit'
import { LiveSearch } from '@/components/LiveSearch'
import { createMr } from './actions'

/** The MR master: a plain list of medical representatives and the territories each covers. No login is attached to an MR. */
export default async function Mrs({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const sp = await searchParams
  const f = flash(sp)
  const ctx = await loadOrg(slug, `/o/${slug}/mrs`)
  requirePerm(ctx, 'mrs.view')
  const manage = can(ctx, 'mrs.manage')
  const status = ['active', 'inactive'].includes(sp.status) ? sp.status : ''
  const term = String(sp.q ?? '').trim().replace(/[%,()*\\]/g, ' ').slice(0, 80)
  let q = ctx.sb.from('mrs').select('id,code,name,active,joined_on,left_on', { count: 'exact' }).eq('org_id', ctx.org.id)
  for (const w of term.split(/\s+/).filter(Boolean).slice(0, 5)) q = q.or(`name.ilike.%${w}%,code.ilike.%${w}%`)
  if (status) q = q.eq('active', status === 'active')
  const { data: rows, count } = await q.order('code').limit(500)
  const ids = (rows ?? []).map(r => r.id as string)
  const { data: links } = ids.length ? await ctx.sb.from('mr_territories').select('mr_id,valid_to,territory:territories(name)').eq('org_id', ctx.org.id).in('mr_id', ids).limit(5000) : { data: [] }
  const terr = new Map<string, string[]>()
  const t = new Date().toISOString().slice(0, 10)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const l of (links ?? []) as any[]) { if (l.valid_to && l.valid_to < t) continue; const n = l.territory?.name; if (n) terr.set(l.mr_id, [...(terr.get(l.mr_id) ?? []), n]) }
  return (
    <main>
      <h1>MRs</h1>
      <p className="sub">Medical representatives and the territories they cover. An MR is a plain record: it has no login. {count ?? 0} shown.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {manage && (
        <details className="add">
          <summary className="btn pri">+ Add MR</summary>
          <form className="card" action={createMr.bind(null, slug)}>
            <h2>Add an MR</h2>
            <div className="row">
              <label className="lbl">Name<input className="fld" name="name" required minLength={2} maxLength={120} /></label>
              <label className="lbl">Code (blank = next number)<input className="fld" name="code" maxLength={30} /></label>
              <label className="lbl">Joining date<input className="fld" name="joined_on" type="date" /></label>
              <Submit className="btn pri auto">Add</Submit>
            </div>
            <p className="muted" style={{ marginTop: 10 }}>Add the territories an MR covers on the MR’s own page, after adding.</p>
          </form>
        </details>
      )}
      <div className="card listcard">
        <LiveSearch base={`/o/${slug}/mrs`} q={term} placeholder="Search name or code" label="Search MRs" />
        <p className="sub" style={{ margin: '8px 0' }}>Show: {[['', 'All'], ['active', 'Active'], ['inactive', 'Inactive']].map(([v, l]) => <Link key={v} href={`/o/${slug}/mrs?${term ? `q=${encodeURIComponent(term)}&` : ''}${v ? `status=${v}` : ''}`} style={{ marginRight: 10, fontWeight: status === v ? 700 : 400 }}>{l}</Link>)}</p>
        {!rows?.length ? <div className="empty">{term || status ? 'No MR matches that.' : <>No MRs yet.{manage ? ' Add the first one above.' : ''}</>}</div> : (
          <div className="scroll">
            <table>
              <thead><tr><th>Code</th><th>Name</th><th>Territories</th><th>Joined</th><th>Status</th></tr></thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.id}>
                    <td className="mono">{r.code}</td>
                    <td><Link href={`/o/${slug}/mrs/${r.id}`}>{r.name}</Link></td>
                    <td>{(terr.get(r.id) ?? []).map(n => <span key={n} className="chip" style={{ marginRight: 4 }}>{n}</span>)}{!(terr.get(r.id) ?? []).length && <span className="muted">—</span>}</td>
                    <td>{r.joined_on ? day(r.joined_on as string) : <span className="muted">—</span>}</td>
                    <td><span className={r.active ? 'chip green' : 'chip'}>{r.active ? 'Active' : r.left_on ? `Left ${day(r.left_on as string)}` : 'Inactive'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </main>
  )
}
