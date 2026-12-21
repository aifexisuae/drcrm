import Link from 'next/link'
import { loadOrg, requirePerm } from '@/lib/auth'
import { money } from '@/lib/format'
import { perfRange, monthsBetween, achievement, growth, band, monthLabel, pct } from '@/lib/mr-performance'

type Perf = { mr_id: string; quantity: string; value: string; lines: string; doctors: string; target_value: string | null; target_qty: string | null; last_month_value: string; prev_month_value: string }
type Mo = { mr_id: string; month: string; value: string; target_value: string | null; target_qty: string | null; quantity: string }

/** All MRs on one table, ranked by achievement; a Trend tab shows every MR by month. Only MR-attributed sales count here. */
export default async function MrPerformance({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const sp = await searchParams
  const ctx = await loadOrg(slug, `/o/${slug}/mrs/performance`)
  requirePerm(ctx, 'mrs.view'); requirePerm(ctx, 'statements.view')
  const r = perfRange(sp)
  const dist = /^[0-9a-f-]{36}$/.test(sp.dist ?? '') ? sp.dist : null
  const view = sp.view === 'trend' ? 'trend' : 'rank'
  const cur = ctx.org.reporting_currency as string
  const args = { p_org: ctx.org.id, p_from: r.fromDate, p_to: r.toDate, p_dist: dist }
  const [{ data: perf, error }, { data: mrs }, { data: dists }, { data: totals }] = await Promise.all([
    ctx.sb.rpc('mr_performance', args),
    ctx.sb.from('mrs').select('id,code,name').eq('org_id', ctx.org.id).limit(2000),
    ctx.sb.from('distributors').select('id,name').eq('org_id', ctx.org.id).order('name'),
    ctx.sb.rpc('attribution_totals', { p_org: ctx.org.id, p_from: r.fromDate, p_to: r.toDate, p_dist: dist }),
  ])
  const trend = view === 'trend' ? ((await ctx.sb.rpc('mr_performance_months', { p_org: ctx.org.id, p_from: r.fromDate, p_to: r.toDate, p_dist: dist })).data ?? []) as Mo[] : []
  const name = new Map((mrs ?? []).map(m => [m.id as string, m]))
  const rows = ((perf ?? []) as Perf[]).map(p => {
    const value = Number(p.value), quantity = Number(p.quantity)
    const tv = p.target_value == null ? null : Number(p.target_value), tq = p.target_qty == null ? null : Number(p.target_qty)
    return { id: p.mr_id, value, quantity, doctors: Number(p.doctors), tv, ach: achievement({ value, quantity, targetValue: tv, targetQty: tq }), gr: growth(Number(p.last_month_value), Number(p.prev_month_value)) }
  }).sort((a, b) => (b.ach ?? -1) - (a.ach ?? -1) || b.value - a.value)
  const sum = (k: 'value' | 'quantity') => rows.reduce((n, x) => n + x[k], 0)
  const tvAll = rows.reduce((n, x) => n + (x.tv ?? 0), 0)
  const q = (over: Record<string, string>) => { const p = new URLSearchParams({ from: r.from, to: r.to, ...(dist ? { dist } : {}), ...over }); return `/o/${slug}/mrs/performance?${p}` }
  const by = new Map(((totals ?? []) as { attribution: string; lines: number | string; value: number | string }[]).map(t => [t.attribution, Number(t.value)]))
  const months = monthsBetween(r.from, r.to)
  return (
    <main>
      <h1>MR performance</h1>
      <p className="sub">What each MR sold, against target. Only MR-attributed sales count: sales with a doctor and an MR. Value is net of returns.</p>
      <form className="filters" method="get">
        <input type="hidden" name="view" value={view} />
        <label>From month<input className="fld" type="month" name="from" defaultValue={r.from} /></label>
        <label>To month<input className="fld" type="month" name="to" defaultValue={r.to} /></label>
        <label>Distributor<select className="fld" name="dist" defaultValue={dist ?? ''}><option value="">All distributors</option>{(dists ?? []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <button className="btn pri" type="submit">Apply</button>
      </form>
      <div className="cat-tabs" role="tablist">
        <Link className={view === 'rank' ? 'on' : ''} href={q({ view: 'rank' })}>Ranking</Link>
        <Link className={view === 'trend' ? 'on' : ''} href={q({ view: 'trend' })}>Trend by month</Link>
      </div>
      {error && <div className="flash error" role="alert">{error.message.includes('forbidden') ? 'You need the MRs and Statements view rights to see this.' : 'Could not load MR performance.'}</div>}
      {view === 'rank' ? (
        <div className="card listcard scroll">
          {!rows.length ? <div className="empty">No MRs yet. Add MRs and link them to doctors and products first.</div> : (
            <table>
              <thead><tr><th>#</th><th>MR</th><th>Doctors</th><th>Quantity</th><th>Value</th><th>Target</th><th>Achievement</th><th>Growth</th></tr></thead>
              <tbody>
                {rows.map((x, i) => (
                  <tr key={x.id}>
                    <td>{i + 1}</td>
                    <td><Link href={`/o/${slug}/mrs/performance/${x.id}?from=${r.from}&to=${r.to}${dist ? `&dist=${dist}` : ''}`}>{name.get(x.id)?.name ?? 'MR'}</Link> <span className="muted mono">{name.get(x.id)?.code}</span></td>
                    <td>{x.doctors}</td><td>{x.quantity.toLocaleString()}</td><td>{money(x.value, cur)}</td>
                    <td>{x.tv == null ? <span className="muted">—</span> : money(x.tv, cur)}</td>
                    <td>{x.ach == null ? <span className="muted">No target</span> : <span className={`chip ${x.ach >= 100 ? 'green' : ''}`}>{pct(x.ach)}</span>}</td>
                    <td>{x.gr == null ? <span className="muted">—</span> : <span style={{ color: x.gr >= 0 ? '#1d6b3a' : '#a3271b' }}>{x.gr >= 0 ? '▲' : '▼'} {Math.abs(x.gr).toFixed(1)}%</span>}</td>
                  </tr>
                ))}
                <tr><td /><td><b>Total, MR-attributed</b></td><td /><td><b>{sum('quantity').toLocaleString()}</b></td><td><b>{money(sum('value'), cur)}</b></td><td>{tvAll ? money(tvAll, cur) : '—'}</td><td>{tvAll ? pct((sum('value') / tvAll) * 100) : '—'}</td><td /></tr>
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div className="card listcard scroll">
          {!trend.length ? <div className="empty">No sales or targets in this period.</div> : (
            <table className="heat">
              <thead><tr><th>MR</th>{months.map(m => <th key={m}>{monthLabel(m)}</th>)}</tr></thead>
              <tbody>
                {[...new Set(trend.map(t => t.mr_id))].map(id => (
                  <tr key={id}>
                    <td><Link href={`/o/${slug}/mrs/performance/${id}?from=${r.from}&to=${r.to}`}>{name.get(id)?.name ?? 'MR'}</Link></td>
                    {months.map(m => {
                      const t = trend.find(x => x.mr_id === id && String(x.month).slice(0, 7) === m)
                      const a = t ? achievement({ value: Number(t.value), quantity: Number(t.quantity), targetValue: t.target_value == null ? null : Number(t.target_value), targetQty: t.target_qty == null ? null : Number(t.target_qty) }) : null
                      const b = band(a)
                      const bg = { g4: '#1b8a52', g3: '#7fb36b', g2: '#d98a00', g1: '#c0392b', '': '#eef1f4' }[b]
                      return <td key={m} title={t ? money(Number(t.value), cur) : ''} style={{ background: bg, color: b ? '#fff' : '#5b6b7a', textAlign: 'center', fontWeight: 600 }}>{a == null ? (t && Number(t.value) ? money(Number(t.value), cur) : '—') : pct(a)}</td>
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="muted" style={{ marginTop: 8 }}>Colour: green 100% or more, light green 90 to 99%, amber 70 to 89%, red below 70%. A grey cell has no target; it shows the value.</p>
        </div>
      )}
      <div className="card scroll">
        <h2>Not counted here, but still in company sales</h2>
        <table>
          <tbody>
            {[['mr_unallocated', 'MR-unallocated', 'Doctor found, no MR linked for that product'], ['shared_chemist', 'Shared chemist', 'Chemist mapped to two doctors for the product'], ['no_doctor', 'Chemist, no doctor', 'Floating until a doctor is linked'], ['floating', 'Floating', 'Chemist not in the chemist master']].map(([k, l, why]) => (
              <tr key={k}><td><b>{l}</b></td><td>{money(by.get(k) ?? 0, cur)}</td><td className="muted">{why}{k === 'mr_unallocated' && <> · <Link href={`/o/${slug}/floating?tab=mr`}>See list</Link></>}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  )
}
