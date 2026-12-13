import Link from 'next/link'
import { loadOrg, requirePerm } from '@/lib/auth'
import { LocalTime } from '@/components/LocalTime'
import { EVENT_LABEL, groupByFile, storyOf, type LogRow, type ReadEvent, type Run } from '@/lib/statements/readstory'

const CHIP: Record<ReadEvent, string> = { uploaded: 'chip blue', duplicate: 'chip amber', read: 'chip green', read_failed: 'chip red', extracted: 'chip green', extract_failed: 'chip red', cleared: 'chip', deleted: 'chip' }
const n = (v: number | undefined) => (v === undefined ? '' : v.toLocaleString('en-IN'))
const v2 = (v: number | undefined) => (v === undefined ? '' : v.toLocaleString('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 2 }))

export default async function ReadLogs({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const sp = await searchParams
  const ctx = await loadOrg(slug, `/o/${slug}/read-logs`)
  requirePerm(ctx, 'audit.view')
  const q = (sp.q ?? '').trim()
  let rows: LogRow[] = []
  let missing = false
  {
    let s = ctx.sb.from('statement_read_log').select('*').eq('org_id', ctx.org.id)
    if (q) s = s.ilike('filename', `%${q.replace(/[%_,()]/g, ' ')}%`)
    const { data, error } = await s.order('id', { ascending: false }).limit(3000)
    if (error) missing = /statement_read_log/.test(error.message)
    rows = (data ?? []) as LogRow[]
  }
  const files = groupByFile(rows)
  const diff = (a: number | undefined, b: number | undefined) => a !== undefined && b !== undefined && Math.abs(a - b) > 0.004

  return (
    <main>
      <h1>Statement read logs</h1>
      <p className="sub">Every upload and read of a statement, kept permanently, even after the statement is cleared or deleted. Open a file to see its story and to compare its extractions.</p>
      {missing && <div className="flash error" role="alert">The log table is not there yet. Run migration 55 in Supabase, then reload this page.</div>}
      <form className="rl-bar" method="get">
        <input name="q" defaultValue={q} placeholder="Search by file name" aria-label="Search by file name" />
        <button className="btn" type="submit">Search</button>
        {q && <Link className="btn" href={`/o/${slug}/read-logs`}>Clear</Link>}
        <a className="btn" href={`/o/${slug}/read-logs/export${q ? `?q=${encodeURIComponent(q)}` : ''}`}>Download log (CSV)</a>
      </form>
      {!files.length && !missing && <div className="card"><p className="sub">{q ? 'No statement matches that name.' : 'Nothing has been logged yet. Each upload, read, extraction, clear and delete from now on will appear here.'}</p></div>}
      {files.map(f => (
        <details key={f.key} className="card rl">
          <summary>
            <div className="rl-title"><b>{f.filename}</b><span className="sub">{[f.distributor, f.period].filter(Boolean).join(' · ')}</span></div>
            <div className="rl-chips">
              <span className="chip">{f.uploads} upload{f.uploads === 1 ? '' : 's'}</span>
              <span className="chip">{f.runs.length} extraction{f.runs.length === 1 ? '' : 's'}</span>
              {f.changed && <span className="chip amber">Results differ between runs</span>}
              <span className="sub"><LocalTime ts={f.last} /></span>
            </div>
          </summary>
          {f.runs.length > 0 && (
            <div className="rl-cmp">
              <h3>Extractions compared</h3>
              <div className="tablewrap"><table>
                <thead><tr><th>When</th><th>Read with</th><th>Lines</th><th>A lines</th><th>A value</th><th>B</th><th>C</th><th>D</th><th>Held back</th><th>Total check</th></tr></thead>
                <tbody>
                  {f.runs.map((r: Run, i: number) => {
                    const p = f.runs[i - 1], c = r.cats, pc = p?.cats
                    return (
                      <tr key={r.at + i}>
                        <td><LocalTime ts={r.at} /></td>
                        <td>{r.model ?? r.method ?? ''}</td>
                        <td className={p && p.rows !== r.rows ? 'rl-diff' : ''}>{n(r.rows)}</td>
                        <td className={diff(pc?.commissionable.lines, c?.commissionable.lines) ? 'rl-diff' : ''}>{n(c?.commissionable.lines)}</td>
                        <td className={diff(pc?.commissionable.value, c?.commissionable.value) ? 'rl-diff' : ''}>{v2(c?.commissionable.value)}</td>
                        <td className={diff(pc?.no_doctor.lines, c?.no_doctor.lines) ? 'rl-diff' : ''}>{n(c?.no_doctor.lines)}</td>
                        <td className={diff(pc?.floating.lines, c?.floating.lines) ? 'rl-diff' : ''}>{n(c?.floating.lines)}</td>
                        <td className={diff(pc?.no_product.lines, c?.no_product.lines) ? 'rl-diff' : ''}>{n(c?.no_product.lines)}</td>
                        <td className={p && p.held !== r.held ? 'rl-diff' : ''}>{n(r.held)}</td>
                        <td>{r.total === 'match' ? '✓ matches' : r.total === 'mismatch' ? '! differs' : '–'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table></div>
              <p className="sub">Highlighted cells changed from the extraction before it.</p>
            </div>
          )}
          <h3>The story</h3>
          <ol className="rl-story">
            {f.events.map(e => (
              <li key={e.id}>
                <span className="rl-when"><LocalTime ts={e.at} /></span>
                <span className={CHIP[e.event]}>{EVENT_LABEL[e.event]}</span>
                <span>{storyOf(e)}</span>
              </li>
            ))}
          </ol>
          <p><a className="btn sm" href={`/o/${slug}/read-logs/export?key=${encodeURIComponent(f.key)}`}>Download this file’s log (CSV)</a></p>
        </details>
      ))}
    </main>
  )
}
