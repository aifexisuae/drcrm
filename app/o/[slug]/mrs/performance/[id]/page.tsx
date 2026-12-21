import Link from 'next/link'
import { notFound } from 'next/navigation'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { money } from '@/lib/format'
import { Submit } from '@/components/Submit'
import { perfRange, monthsBetween, achievement, growth, monthLabel, pct } from '@/lib/mr-performance'
import { saveMrTarget, removeMrTarget } from '../actions'

type Mo = { month: string; quantity: string; value: string; target_value: string | null; target_qty: string | null }
type Bd = { key: string; label: string; extra: string | null; quantity: string; value: string; lines: string }
type Tv = { product_id: string; product_name: string; target_value: string | null; target_qty: string | null; actual_value: string; actual_qty: string }
const TABS = [['doctor', 'Doctors'], ['product', 'Products'], ['territory', 'Territories'], ['chemist', 'Chemists'], ['distributor', 'Distributors'], ['target', 'Target vs actual']] as const

/** One MR: totals, month by month against target, and a breakdown by doctor, product, territory, chemist or distributor. */
export default async function MrPerformanceDetail({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug, id } = await params
  const sp = await searchParams
  const f = flash(sp)
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound()
  const ctx = await loadOrg(slug, `/o/${slug}/mrs/performance/${id}`)
  requirePerm(ctx, 'mrs.view'); requirePerm(ctx, 'statements.view')
  const manage = can(ctx, 'mrs.manage')
  const cur = ctx.org.reporting_currency as string
  const r = perfRange(sp)
  const dist = /^[0-9a-f-]{36}$/.test(sp.dist ?? '') ? sp.dist : null
  const tab = TABS.some(t => t[0] === sp.tab) ? sp.tab! : 'doctor'
  const { data: mr } = await ctx.sb.from('mrs').select('id,code,name,active').eq('id', id).eq('org_id', ctx.org.id).maybeSingle()
  if (!mr) notFound()
  const base = { p_org: ctx.org.id, p_from: r.fromDate, p_to: r.toDate, p_dist: dist }
  const [{ data: perf }, { data: mo }, { data: dists }, bd, tv, tList, prods] = await Promise.all([
    ctx.sb.rpc('mr_performance', base),
    ctx.sb.rpc('mr_performance_months', { ...base, p_mr: id }),
    ctx.sb.from('distributors').select('id,name').eq('org_id', ctx.org.id).order('name'),
    tab !== 'target' ? ctx.sb.rpc('mr_performance_breakdown', { ...base, p_mr: id, p_dim: tab }) : Promise.resolve({ data: [] }),
    tab === 'target' ? ctx.sb.rpc('mr_target_vs_actual', { ...base, p_mr: id }) : Promise.resolve({ data: [] }),
    tab === 'target' ? ctx.sb.from('mr_targets').select('id,month,target_value,target_qty,version,product:products(name)').eq('org_id', ctx.org.id).eq('mr_id', id).gte('month', r.fromDate).lte('month', r.toDate).order('month', { ascending: false }).limit(500) : Promise.resolve({ data: [] }),
    tab === 'target' && manage ? ctx.sb.from('products').select('id,name').eq('org_id', ctx.org.id).eq('active', true).order('name').limit(5000) : Promise.resolve({ data: [] }),
  ])
  const all = (perf ?? []) as { mr_id: string; quantity: string; value: string; doctors: string; target_value: string | null; target_qty: string | null; last_month_value: string; prev_month_value: string }[]
  const me = all.find(x => x.mr_id === id)
  const value = Number(me?.value ?? 0), qty = Number(me?.quantity ?? 0)
  const tvv = me?.target_value == null ? null : Number(me.target_value), tqq = me?.target_qty == null ? null : Number(me.target_qty)
  const ach = achievement({ value, quantity: qty, targetValue: tvv, targetQty: tqq })
  const gr = me ? growth(Number(me.last_month_value), Number(me.prev_month_value)) : null
  const rank = [...all].sort((a, b) => Number(b.value) - Number(a.value)).findIndex(x => x.mr_id === id) + 1
  const months = monthsBetween(r.from, r.to)
  const byMonth = new Map(((mo ?? []) as Mo[]).map(m => [String(m.month).slice(0, 7), m]))
  const series = months.map(m => { const x = byMonth.get(m); return { m, v: Number(x?.value ?? 0), t: x?.target_value == null ? null : Number(x.target_value) } })
  const top = Math.max(1, ...series.map(s => Math.max(s.v, s.t ?? 0)))
  const qs = (over: Record<string, string>) => `?${new URLSearchParams({ from: r.from, to: r.to, ...(dist ? { dist } : {}), tab, ...over })}`
  const rows = (bd.data ?? []) as Bd[]
  return (
    <main>
      <p className="sub"><Link href={`/o/${slug}/mrs/performance?from=${r.from}&to=${r.to}${dist ? `&dist=${dist}` : ''}`}>← All MRs</Link></p>
      <h1>{mr.name} <span className="muted mono">{mr.code}</span></h1>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <form className="filters" method="get">
        <input type="hidden" name="tab" value={tab} />
        <label>From month<input className="fld" type="month" name="from" defaultValue={r.from} /></label>
        <label>To month<input className="fld" type="month" name="to" defaultValue={r.to} /></label>
        <label>Distributor<select className="fld" name="dist" defaultValue={dist ?? ''}><option value="">All distributors</option>{(dists ?? []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <button className="btn pri" type="submit">Apply</button>
      </form>

      <div className="kpis">
        <div className="card"><div className="muted">Sales value</div><h2>{money(value, cur)}</h2><div className="muted">Net of returns</div></div>
        <div className="card"><div className="muted">Quantity</div><h2>{qty.toLocaleString()}</h2><div className="muted">{me?.doctors ?? 0} doctors</div></div>
        <div className="card"><div className="muted">Target</div><h2>{tvv != null ? money(tvv, cur) : tqq != null ? `${tqq.toLocaleString()} units` : '—'}</h2><div className="muted">{ach == null ? 'No target set' : `${pct(ach)} achieved`}</div></div>
        <div className="card"><div className="muted">Rank</div><h2>{rank ? `#${rank}` : '—'}</h2><div className="muted">of {all.length} MRs{gr != null ? ` · ${gr >= 0 ? '▲' : '▼'} ${Math.abs(gr).toFixed(1)}% last month` : ''}</div></div>
      </div>

      <div className="card">
        <h2>Month by month</h2>
        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', height: 170, paddingTop: 10 }} role="img" aria-label="Monthly sales against target">
          {series.map(s => (
            <div key={s.m} style={{ flex: 1, minWidth: 28, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'center', height: '100%', position: 'relative' }} title={`${monthLabel(s.m)}: ${money(s.v, cur)}${s.t != null ? ` of ${money(s.t, cur)}` : ''}`}>
              {s.t != null && <div style={{ position: 'absolute', bottom: `${(s.t / top) * 100}%`, left: 0, right: 0, borderTop: '2px dashed #d98a00' }} />}
              <div style={{ width: '70%', height: `${Math.max(0, (s.v / top) * 100)}%`, background: s.t != null && s.v >= s.t ? '#1b8a52' : '#2f6fb0', borderRadius: '3px 3px 0 0' }} />
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 10 }}>{series.map(s => <div key={s.m} className="muted" style={{ flex: 1, minWidth: 28, textAlign: 'center', fontSize: 12 }}>{monthLabel(s.m)}</div>)}</div>
        <p className="muted" style={{ marginTop: 6 }}>Bars are sales value. The dashed line is the value target for the month. A bar is green when the target is met.</p>
      </div>

      <div className="cat-tabs" role="tablist">{TABS.map(([k, l]) => <Link key={k} className={tab === k ? 'on' : ''} href={qs({ tab: k })}>{l}</Link>)}</div>

      {tab !== 'target' ? (
        <div className="card listcard scroll">
          {!rows.length ? <div className="empty">No MR-attributed sales in this period.</div> : (
            <table>
              <thead><tr><th>{TABS.find(t => t[0] === tab)![1].replace(/s$/, '')}</th>{tab === 'doctor' && <th>Territory</th>}{tab === 'chemist' && <th>Doctor</th>}<th>Quantity</th><th>Value</th><th>Share</th></tr></thead>
              <tbody>{rows.map(x => <tr key={x.key}><td>{x.label ?? '—'}</td>{(tab === 'doctor' || tab === 'chemist') && <td>{x.extra ?? '—'}</td>}<td>{Number(x.quantity).toLocaleString()}</td><td>{money(Number(x.value), cur)}</td><td>{value ? pct((Number(x.value) / value) * 100, 1) : '—'}</td></tr>)}</tbody>
            </table>
          )}
          {rows.length >= 1000 && <p className="muted">Showing the top 1,000.</p>}
        </div>
      ) : (
        <>
          <div className="card listcard scroll">
            <h2>Target against actual, by product</h2>
            {!((tv.data ?? []) as Tv[]).length ? <div className="empty">No targets or sales for this period.</div> : (
              <table>
                <thead><tr><th>Product</th><th>Target value</th><th>Actual value</th><th>Target qty</th><th>Actual qty</th><th>Achievement</th></tr></thead>
                <tbody>{((tv.data ?? []) as Tv[]).map(x => { const a = achievement({ value: Number(x.actual_value), quantity: Number(x.actual_qty), targetValue: x.target_value == null ? null : Number(x.target_value), targetQty: x.target_qty == null ? null : Number(x.target_qty) }); return <tr key={x.product_id}><td>{x.product_name}</td><td>{x.target_value == null ? '—' : money(Number(x.target_value), cur)}</td><td>{money(Number(x.actual_value), cur)}</td><td>{x.target_qty == null ? '—' : Number(x.target_qty).toLocaleString()}</td><td>{Number(x.actual_qty).toLocaleString()}</td><td>{a == null ? <span className="muted">No target</span> : pct(a)}</td></tr> })}</tbody>
              </table>
            )}
          </div>
          <div className="card listcard scroll">
            <h2>Targets in this period</h2>
            {manage && (
              <form action={saveMrTarget.bind(null, slug)} className="row">
                <input type="hidden" name="mr_id" value={id} />
                <label className="lbl">Product<select className="fld" name="product_id" required defaultValue=""><option value="" disabled>Choose product</option>{((prods.data ?? []) as { id: string; name: string }[]).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
                <label className="lbl">Month<input className="fld" type="month" name="month" required defaultValue={r.to} /></label>
                <label className="lbl">Target value<input className="fld" name="target_value" inputMode="decimal" placeholder="optional" /></label>
                <label className="lbl">Target quantity<input className="fld" name="target_qty" inputMode="decimal" placeholder="optional" /></label>
                <Submit className="btn pri">Save target</Submit>
              </form>
            )}
            {manage && <p className="muted">A month that already has a target for the product is changed. Achievement uses the value target when there is one, otherwise the quantity target. To load many at once, use Bulk import, MR targets.</p>}
            {!((tList.data ?? []) as unknown[]).length ? <div className="empty">No targets set for this period.</div> : (
              <table>
                <thead><tr><th>Month</th><th>Product</th><th>Target value</th><th>Target qty</th>{manage && <th />}</tr></thead>
                <tbody>{((tList.data ?? []) as unknown as { id: string; month: string; target_value: string | null; target_qty: string | null; product: { name: string } | { name: string }[] | null }[]).map(t => (
                  <tr key={t.id}><td>{monthLabel(String(t.month).slice(0, 7))}</td><td>{(Array.isArray(t.product) ? t.product[0] : t.product)?.name ?? '—'}</td><td>{t.target_value == null ? '—' : money(Number(t.target_value), cur)}</td><td>{t.target_qty == null ? '—' : Number(t.target_qty).toLocaleString()}</td>
                    {manage && <td><form action={removeMrTarget.bind(null, slug)}><input type="hidden" name="mr_id" value={id} /><input type="hidden" name="id" value={t.id} /><Submit className="btn sm">Remove</Submit></form></td>}</tr>
                ))}</tbody>
              </table>
            )}
          </div>
        </>
      )}
    </main>
  )
}
