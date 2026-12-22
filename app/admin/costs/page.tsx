import { requirePlatformAdmin, flash } from '@/lib/auth'
import { billMonth, loadBilling } from '@/lib/billing/data'
import { COST_ITEMS, monthName, round2, split } from '@/lib/billing/calc'
import { money } from '@/lib/format'
import { Submit } from '@/components/Submit'
import { saveCosts } from '../billing/actions'

export default async function Costs({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams
  const f = flash(sp)
  const { sb } = await requirePlatformAdmin()
  const month = billMonth(sp.month), ym = month.slice(0, 7)
  const [{ orgs, bills }, cost] = await Promise.all([loadBilling(sb, month), sb.rpc('platform_cost', { p_month: month })])
  if (cost.error) throw new Error(cost.error.message)
  const saved = cost.data?.[0] as { month: string; items: Record<string, number>; rates: Record<string, number> } | undefined
  const items = saved?.items ?? {}, rates = saved?.rates ?? {}
  const usd = (group: string) => COST_ITEMS.filter(i => i.group === group).reduce((s, i) => s + Number(items[i.key] ?? 0), 0)
  const inr = (c: string) => (c === 'INR' ? 1 : Number(rates[c] ?? 0))
  const hosting = round2(usd('hosting') * inr('USD')), database = round2(usd('database') * inr('USD'))

  // Every organisation that used the system or was billed carries a share of the running cost.
  const rows = orgs.map(o => {
    const b = bills.find(x => x.org_id === o.org_id)
    return { name: o.name, statements: b ? b.statements : o.statements, billed: b ? round2(Number(b.subtotal) * inr(b.currency)) : 0, currency: b?.currency, used: !!b || o.statements > 0 }
  }).filter(r => r.used)
  const weights = rows.map(r => r.statements)
  const h = split(hosting, weights), d = split(database, weights)
  const statements = weights.reduce((a, b) => a + b, 0)
  const billed = round2(rows.reduce((s, r) => s + r.billed, 0)), margin = round2(billed - hosting - database)
  const noRate = [...new Set(rows.filter(r => r.currency && !inr(r.currency)).map(r => r.currency))]
  if (hosting + database === 0 && usd('hosting') + usd('database') > 0) noRate.push('USD')

  return (
    <main>
      <h1>Cost and margin</h1>
      <p className="sub">Your own running costs. Never shown to organisations.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {noRate.length > 0 && <div className="flash warn">No INR rate for {noRate.join(', ')}, so those amounts show as zero.</div>}
      {saved && saved.month !== month && <div className="flash warn">Figures carried over from {monthName(saved.month)}. Check them and save this month.</div>}
      <form className="card row" method="get">
        <label className="lbl">Month<input className="fld" type="month" name="month" defaultValue={ym} max={billMonth().slice(0, 7)} required /></label>
        <button className="btn auto" type="submit">Show</button>
      </form>
      <div className="kpis">
        <div className="kpi"><div className="l">Billed before tax</div><div className="v">{money(billed, 'INR')}</div><div className="s">all currencies in INR</div></div>
        <div className="kpi"><div className="l">Hosting (Vercel)</div><div className="v">{money(hosting, 'INR')}</div><div className="s">USD {usd('hosting').toFixed(2)}</div></div>
        <div className="kpi"><div className="l">Database (Supabase)</div><div className="v">{money(database, 'INR')}</div><div className="s">USD {usd('database').toFixed(2)}</div></div>
        <div className="kpi"><div className="l">Margin</div><div className="v">{money(margin, 'INR')}</div><div className="s">{billed > 0 ? `${round2(margin / billed * 100)}% before other costs` : 'nothing billed yet'}</div></div>
      </div>
      <form key={ym} action={saveCosts.bind(null, month)}>
        {(['hosting', 'database'] as const).map(g => (
          <div className="card" key={g}><h2>{g === 'hosting' ? 'Hosting: Vercel (USD)' : 'Database: Supabase (USD)'}</h2><div className="row">
            {COST_ITEMS.filter(i => i.group === g).map(i => <label className="lbl" key={i.key}>{i.label}<input className="fld" type="number" min="0" step="0.01" name={i.key} defaultValue={items[i.key] ?? 0} required /></label>)}
          </div></div>
        ))}
        <div className="card"><h2>Exchange rates used</h2><div className="row">
          <label className="lbl">1 USD in INR<input className="fld" type="number" min="0" step="0.0001" name="USD" defaultValue={rates.USD ?? 0} required /></label>
          <label className="lbl">1 AED in INR<input className="fld" type="number" min="0" step="0.0001" name="AED" defaultValue={rates.AED ?? 0} required /></label>
        </div></div>
        <Submit className="btn pri">Save month</Submit>
      </form>
      <div className="card scroll" style={{ marginTop: 22 }}><h2>Estimated cost and margin per organisation</h2><table>
        <thead><tr><th>Organisation</th><th>Statement share</th><th>Billed</th><th>Hosting</th><th>Database</th><th>Total cost</th><th>Margin</th></tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={7} className="empty">No bills or statements for this month.</td></tr>}
          {rows.map((r, i) => (
            <tr key={r.name + i}><td>{r.name}</td><td>{statements ? `${round2(r.statements / statements * 100)}% (${r.statements})` : 'equal share'}</td>
              <td>{money(r.billed, 'INR')}</td><td>{money(h[i], 'INR')}</td><td>{money(d[i], 'INR')}</td><td>{money(round2(h[i] + d[i]), 'INR')}</td><td>{money(round2(r.billed - h[i] - d[i]), 'INR')}</td></tr>
          ))}
        </tbody>
      </table><p className="sub">The split by statement share is an estimate. Vercel and Supabase do not report cost per organisation.</p></div>
    </main>
  )
}
