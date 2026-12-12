import Link from 'next/link'
import { loadOrg, requirePerm, can } from '@/lib/auth'
import { money } from '@/lib/format'
import { loadWorkbench } from '@/lib/workbench/load'
import { applyFilters, sortItems, groupItems, paginate, summarise, ageText, TYPES, SEVERITY, type Group } from '@/lib/workbench/items'
import { parseQuery } from '@/lib/workbench/query'

export const dynamic = 'force-dynamic'
const PERIODS = [['all', 'All time'], ['month', 'This month'], ['prev', 'Last month'], ['fy', 'This financial year']]

export default async function Workbench({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { slug } = await params
  const ctx = await loadOrg(slug, `/o/${slug}/workbench`)
  if (!(can(ctx, 'exceptions.view') || can(ctx, 'statements.view') || can(ctx, 'settlements.view'))) requirePerm(ctx, 'exceptions.view')
  const cur = ctx.org.reporting_currency as string
  const now = Date.now()
  const q = parseQuery(await searchParams, new Date(now).toISOString().slice(0, 10), String(ctx.org.country))
  const { items, distributors } = await loadWorkbench(ctx)
  const shown = sortItems(applyFilters(items, q.filters), q.sort)
  const sum = summarise(shown, now)
  const pg = paginate(shown, q.page)
  const groups: Group[] = groupItems(pg.rows, q.group)
  const link = (over: Record<string, string>) => {
    const p = new URLSearchParams(q.qs); for (const [k, v] of Object.entries(over)) v ? p.set(k, v) : p.delete(k)
    const s = p.toString(); return `/o/${slug}/workbench${s ? `?${s}` : ''}`
  }
  const f = q.filters
  return (
    <main>
      <h1>Exception workbench</h1>
      <p className="sub">Everything that needs attention, in one place. Each row is one cause, so one fix clears all its lines. This page only shows; the “Fix” link opens the screen where the problem is resolved.</p>

      <div className="cards">
        <div className="card"><small>Open items</small><div className="big">{sum.items.toLocaleString('en-IN')}</div></div>
        <div className="card"><small>Sales value affected</small><div className="big">{money(sum.value, cur)}</div></div>
        <div className="card"><small>Critical</small><div className="big">{sum.critical.toLocaleString('en-IN')}</div></div>
        <div className="card"><small>Oldest waiting</small><div className="big">{sum.items ? `${sum.oldestDays} d` : '—'}</div>{sum.oldestLabel && <small>{sum.oldestLabel}</small>}</div>
      </div>

      <form className="card" method="get" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'end' }}>
        <label className="lbl">Search<input className="fld" name="q" defaultValue={f.q} placeholder="Chemist, product, distributor" /></label>
        <label className="lbl">Type<select className="fld" name="type" defaultValue={f.type}><option value="">All types</option>{Object.entries(TYPES).map(([k, t]) => <option key={k} value={k}>{t.label}</option>)}</select></label>
        <label className="lbl">Severity<select className="fld" name="severity" defaultValue={f.severity}><option value="">All</option>{Object.entries(SEVERITY).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}</select></label>
        <label className="lbl">Distributor<select className="fld" name="dist" defaultValue={f.dist}><option value="">All</option>{distributors.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label className="lbl">Period<select className="fld" name="p" defaultValue={q.periodKey}>{PERIODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="lbl">Group by<select className="fld" name="group" defaultValue={q.group}><option value="cause">Cause</option><option value="distributor">Distributor</option><option value="type">Type</option><option value="period">Period</option><option value="none">No grouping</option></select></label>
        <label className="lbl">Sort<select className="fld" name="sort" defaultValue={q.sort}><option value="priority">Priority</option><option value="value">Value</option><option value="oldest">Oldest</option></select></label>
        <button className="btn pri" type="submit">Apply</button>
        {q.qs && <Link className="btn" href={`/o/${slug}/workbench`}>Clear</Link>}
        <Link className="btn" href={`/o/${slug}/workbench/export${q.qs ? `?${q.qs}` : ''}`}>Download CSV</Link>
      </form>

      {shown.length === 0 ? (
        <div className="card empty"><b>{items.length === 0 ? 'Nothing needs attention.' : 'Nothing matches these filters.'}</b></div>
      ) : groups.map(g => (
        <div key={g.label || 'all'} className="card listcard">
          {g.label && <h2 style={{ margin: '0 0 8px' }}>{g.label} <small>{g.items.length} item{g.items.length === 1 ? '' : 's'}{g.value ? ` · ${money(g.value, cur)}` : ''}</small></h2>}
          <table>
            <thead><tr><th>Severity</th><th>What is wrong</th><th>Distributor</th><th className="num">Lines</th><th className="num">Value</th><th>Waiting</th><th /></tr></thead>
            <tbody>{g.items.map(i => (
              <tr key={i.key}>
                <td><span className={`chip ${SEVERITY[i.severity].chip}`}>{SEVERITY[i.severity].label}</span></td>
                <td><b>{i.title}</b><br /><small>{TYPES[i.type].label} · {i.detail}</small></td>
                <td>{i.distributor || '—'}</td>
                <td className="num">{i.lines ?? '—'}</td>
                <td className="num">{i.value != null ? money(i.value, cur) : '—'}</td>
                <td>{ageText(i.since, now)}</td>
                <td className="act"><Link className="btn sm" href={i.href}>Fix →</Link></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ))}

      {pg.pages > 1 && (
        <p style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          {pg.page > 1 && <Link className="btn sm" href={link({ page: String(pg.page - 1) })}>← Previous</Link>}
          <small>Page {pg.page} of {pg.pages}</small>
          {pg.page < pg.pages && <Link className="btn sm" href={link({ page: String(pg.page + 1) })}>Next →</Link>}
        </p>
      )}
    </main>
  )
}
