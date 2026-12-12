import Link from 'next/link'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { people, nameOf } from '@/lib/members'
import { day, when } from '@/lib/format'
import { Submit } from '@/components/Submit'
import { refreshStatementStatuses } from '@/lib/statements/status'

const chip = (s: string) => s === 'extracted' ? 'chip green' : s === 'failed' ? 'chip red' : s === 'needs_review' ? 'chip amber' : 'chip blue'

export default async function Statements({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/statements`)
  requirePerm(ctx, 'statements.view')
  const upload = can(ctx, 'statements.upload')
  await refreshStatementStatuses(ctx.org.id)   // clears "needs review" on statements whose exceptions are all cleared
  const [{ data: files }, { data: dists }, team] = await Promise.all([
    ctx.sb.from('statement_files').select('id,distributor_id,filename,period_start,period_end,status,row_count,uploaded_by,created_at,kind,filed').eq('org_id', ctx.org.id).order('created_at', { ascending: false }).limit(200),
    ctx.sb.from('distributors').select('id,name,active').eq('org_id', ctx.org.id).order('name'),
    people(ctx),
  ])
  const dn = (id: string) => dists?.find(d => d.id === id)?.name ?? id.slice(0, 8)
  return (
    <main>
      <h1>Distributor statements</h1>
      <p className="sub">Every uploaded distributor statement, with its period and status. The original file is kept unchanged.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {upload && <p className="sub">To add a statement, use <Link href={`/o/${slug}/agent`}>Import agent</Link>. Both the agent upload and the manual upload are there.</p>}
      <div className="card scroll">
        {!files?.length ? <div className="empty">No statements uploaded yet.</div> : (
          <table>
            <thead><tr><th>File</th><th>Distributor</th><th>Period</th><th>Status</th><th>Lines</th><th>Uploaded</th></tr></thead>
            <tbody>
              {files.map(x => (
                <tr key={x.id}>
                  <td><Link href={`/o/${slug}/statements/${x.id}`}><b>{x.filename}</b></Link>{x.kind === 'stock_sale' ? <><br /><small>Stock and sale</small></> : null}</td><td>{dn(x.distributor_id)}</td><td>{day(x.period_start)} – {day(x.period_end)}</td>
                  <td><span className={chip(x.status)}>{x.status.replace('_', ' ')}</span>{x.filed && x.filed !== 'incoming' ? <><br /><small>Filed: {x.filed}</small></> : null}</td>
                  <td>{x.row_count ?? '—'}</td>
                  <td>{when(x.created_at)}<br /><small>{nameOf(team, x.uploaded_by)}</small></td>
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
