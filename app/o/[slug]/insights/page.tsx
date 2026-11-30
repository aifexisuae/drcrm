import Link from 'next/link'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { money, chemistName } from '@/lib/format'
import { Submit } from '@/components/Submit'
import { saveTarget } from './actions'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const num = (v: unknown) => Number(v ?? 0)
const ymd = (v: unknown) => String(v).slice(0, 10)

/** Change against an earlier figure, as text and direction. */
function Delta({ now, before, label }: { now: number; before: number; label: string }) {
  if (!before) return <small>{label}: no earlier figure</small>
  const p = ((now - before) / Math.abs(before)) * 100
  return <small className={`delta ${p >= 0 ? 'up' : 'down'}`}>{p >= 0 ? '▲' : '▼'} {Math.abs(p).toFixed(1)}% {label}</small>
}

export default async function Insights({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const sp = await searchParams
  const f = flash(sp)
  const ctx = await loadOrg(slug, `/o/${slug}/insights`)
  requirePerm(ctx, 'statements.view')
  const manage = can(ctx, 'distributors.manage')
  const cur = ctx.org.reporting_currency as string
  const nowMonth = new Date().toISOString().slice(0, 7)
  const month = /^\d{4}-\d{2}$/.test(sp.month ?? '') ? sp.month : nowMonth
  const dist = uuid.test(sp.dist ?? '') ? sp.dist : ''
  const from = `${month}-01`
  const to = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10)
  const yearFrom = `${month.slice(0, 4)}-01-01`

  const [ov, tr, ch, byDist, byProd, byCat, { data: dists }] = await Promise.all([
    ctx.sb.rpc('kpi_overview', { p_org: ctx.org.id, p_month: from, p_dist: dist || null }),
    ctx.sb.rpc('kpi_trend', { p_org: ctx.org.id, p_months: 12, p_dist: dist || null, p_end: to }),
    ctx.sb.rpc('kpi_chemists', { p_org: ctx.org.id, p_from: yearFrom, p_to: to, p_dist: dist || null, p_limit: 15 }),
    ctx.sb.rpc('kpi_split', { p_org: ctx.org.id, p_from: from, p_to: to, p_by: 'distributor', p_dist: dist || null }),
    ctx.sb.rpc('kpi_split', { p_org: ctx.org.id, p_from: from, p_to: to, p_by: 'product', p_dist: dist || null }),
    ctx.sb.rpc('kpi_split', { p_org: ctx.org.id, p_from: from, p_to: to, p_by: 'category', p_dist: dist || null }),
    ctx.sb.from('distributors').select('id,name').eq('org_id', ctx.org.id).order('name'),
  ])
  const o = ((ov.data ?? [])[0] ?? {}) as Record<string, unknown>
  const trend = (tr.data ?? []) as { month: string; net: string; chemists: number; target: string | null }[]
  const chem = (ch.data ?? []) as { rank: number; pharmacy_id: string | null; name: string; value: string; share: string; cum_share: string; abc: string; chemists_total: number }[]
  const split = (r: { data: unknown }) => (r.data ?? []) as { id: string | null; label: string; value: string; share: string; lines: number }[]
  const top = Math.max(1, ...trend.map(t => Math.max(num(t.net), num(t.target))))
  const net = num(o.net), target = o.target == null ? null : num(o.target)
  const monthLabel = `${MON[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`
  const empty = trend.every(t => num(t.net) === 0)
  const abcCount = (k: string) => chem.filter(c => c.abc === k).length

  return (
    <main>
      <h1>Sales insights</h1>
      <p className="sub">How sales are going, from your saved distributor statements. Net sales are invoices less returns and credit notes. A chemist is active in a month when it has at least one sale. Figures cover every statement saved so far, so a month is only complete once all its statements have arrived (see the Statement tracker).</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}

      <form className="filters" method="get">
        <label>Month<input className="fld" type="month" name="month" defaultValue={month} max={nowMonth} /></label>
        <label>Distributor<select className="fld" name="dist" defaultValue={dist}><option value="">All distributors</option>{(dists ?? []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <button className="btn pri" type="submit">Apply</button>
        {dist && <Link className="btn" href={`/o/${slug}/insights?month=${month}`}>All distributors</Link>}
      </form>

      {empty ? <div className="card empty">No sales in the last twelve months up to {monthLabel}. Save a statement first, or pick a later month.</div> : (<>
        <div className="kpis">
          <div className="kpi"><div className="l">Net sales · {monthLabel}</div><div className="v">{money(net, cur)}</div>
            <div className="s"><Delta now={net} before={num(o.prev_month)} label="vs last month" /><br /><Delta now={net} before={num(o.prev_year)} label="vs same month last year" /></div></div>
          <div className="kpi"><div className="l">Year to date</div><div className="v">{money(num(o.ytd), cur)}</div>
            <div className="s"><Delta now={num(o.ytd)} before={num(o.prev_ytd)} label="vs last year to date" /></div></div>
          <div className="kpi"><div className="l">Target</div>
            <div className="v">{target === null ? '—' : `${target > 0 ? Math.round((net / target) * 100) : 0}%`}</div>
            <div className="s">{target === null ? 'No target set for this month' : `${money(net, cur)} of ${money(target, cur)}`}</div></div>
          <div className="kpi"><div className="l">Active chemists</div><div className="v">{num(o.active_chemists).toLocaleString()}</div>
            <div className="s">{num(o.new_chemists)} new · {num(o.lapsed_chemists)} lapsed since the last 3 months</div></div>
          <div className="kpi"><div className="l">Returns</div><div className="v">{money(num(o.returns), cur)}</div>
            <div className="s">{net + num(o.returns) > 0 ? `${((num(o.returns) / (net + num(o.returns))) * 100).toFixed(1)}% of invoiced` : ' '}</div></div>
          <div className="kpi"><div className="l">Concentration</div><div className="v">{num(o.top10_share)}%</div>
            <div className="s">of the month from the top 10 chemists</div></div>
        </div>

        <div className="card">
          <h2 style={{ fontSize: 15, margin: '0 0 8px' }}>Last 12 months <small style={{ fontWeight: 400 }}>(dark bar = selected month, orange line = target)</small></h2>
          <div className="trend" role="img" aria-label="Net sales by month">
            {trend.map(t => (
              <div className="col" key={ymd(t.month)} title={`${MON[Number(ymd(t.month).slice(5, 7)) - 1]} ${ymd(t.month).slice(0, 4)}: ${money(num(t.net), cur)}`}>
                <div className="plot">
                  <div className={`bar${ymd(t.month).slice(0, 7) === month ? ' cur' : ''}`} style={{ height: `${Math.max(1, (Math.max(0, num(t.net)) / top) * 100)}%` }} />
                  {t.target != null && <span className="tgt" style={{ bottom: `${Math.min(100, (num(t.target) / top) * 100)}%` }} />}
                </div>
                <small>{MON[Number(ymd(t.month).slice(5, 7)) - 1]}</small>
              </div>))}
          </div>
          <table style={{ marginTop: 10 }}>
            <thead><tr><th>Month</th><th style={{ textAlign: 'right' }}>Net sales</th><th style={{ textAlign: 'right' }}>Target</th><th style={{ textAlign: 'right' }}>Active chemists</th></tr></thead>
            <tbody>{[...trend].reverse().map(t => (
              <tr key={ymd(t.month)}><td>{MON[Number(ymd(t.month).slice(5, 7)) - 1]} {ymd(t.month).slice(0, 4)}</td>
                <td style={{ textAlign: 'right' }}>{money(num(t.net), cur)}</td>
                <td style={{ textAlign: 'right' }}>{t.target == null ? '—' : money(num(t.target), cur)}</td>
                <td style={{ textAlign: 'right' }}>{num(t.chemists)}</td></tr>))}</tbody>
          </table>
          {manage && (
            <details className="edit" style={{ marginTop: 10 }}><summary className="btn sm">{target === null ? 'Set a target for ' : 'Change the target for '}{monthLabel}{dist ? ' (this distributor)' : ''}</summary>
              <form className="pane" action={saveTarget.bind(null, slug, month, dist)}>
                <label className="lbl">Target ({cur}), blank to remove<input className="fld" name="amount" inputMode="decimal" defaultValue={target ?? ''} /></label>
                <Submit className="btn sm pri">Save</Submit>
              </form></details>)}
        </div>

        <div className="card listcard">
          <h2 style={{ fontSize: 15, margin: '14px 16px 4px' }}>Top chemists, {month.slice(0, 4)} year to date</h2>
          <p className="sub" style={{ margin: '0 16px 8px' }}>Class A is the group that makes the first 80% of sales, B the next 15%, C the last 5%. {chem[0] ? `${chem[0].chemists_total} chemists bought; the top ${chem.length} are shown (${abcCount('A')} A, ${abcCount('B')} B, ${abcCount('C')} C).` : ''}</p>
          <table>
            <thead><tr><th>#</th><th>Chemist</th><th style={{ textAlign: 'right' }}>Net sales</th><th>Share</th><th style={{ textAlign: 'right' }}>Running</th><th>Class</th></tr></thead>
            <tbody>
              {chem.length === 0 && <tr><td colSpan={6} className="empty">No chemist sales in this period.</td></tr>}
              {chem.map(c => (
                <tr key={c.rank}><td>{c.rank}</td>
                  <td>{c.pharmacy_id ? <Link href={`/o/${slug}/pharmacies/${c.pharmacy_id}`}>{chemistName(c.name)}</Link> : <>{chemistName(c.name)} <span className="chip amber">not in master</span></>}</td>
                  <td style={{ textAlign: 'right' }}>{money(num(c.value), cur)}</td>
                  <td><span className="share" style={{ width: `${Math.max(2, Math.min(100, num(c.share)) * 1.2)}px` }} />{num(c.share)}%</td>
                  <td style={{ textAlign: 'right' }}>{num(c.cum_share)}%</td>
                  <td><span className={c.abc === 'A' ? 'chip green' : c.abc === 'B' ? 'chip amber' : 'chip'}>{c.abc}</span></td></tr>))}
            </tbody>
          </table>
        </div>

        {[['By distributor', split(byDist)], ['By product', split(byProd)], ['By sales category', split(byCat)]].map(([title, rows]) => (
          <div className="card listcard" key={title as string}>
            <h2 style={{ fontSize: 15, margin: '14px 16px 4px' }}>{title as string} · {monthLabel}</h2>
            <table>
              <thead><tr><th>Name</th><th style={{ textAlign: 'right' }}>Net sales</th><th>Share</th><th style={{ textAlign: 'right' }}>Lines</th></tr></thead>
              <tbody>
                {(rows as ReturnType<typeof split>).length === 0 && <tr><td colSpan={4} className="empty">No sales this month.</td></tr>}
                {(rows as ReturnType<typeof split>).slice(0, 12).map(r => (
                  <tr key={r.label}><td>{r.label}</td><td style={{ textAlign: 'right' }}>{money(num(r.value), cur)}</td>
                    <td><span className="share" style={{ width: `${Math.max(2, Math.min(100, num(r.share)) * 1.2)}px` }} />{num(r.share)}%</td>
                    <td style={{ textAlign: 'right' }}>{num(r.lines).toLocaleString()}</td></tr>))}
              </tbody>
            </table>
          </div>))}
      </>)}
    </main>
  )
}
