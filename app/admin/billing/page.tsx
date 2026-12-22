import Link from 'next/link'
import { requirePlatformAdmin, flash } from '@/lib/auth'
import { billMonth, loadBilling } from '@/lib/billing/data'
import { monthName, planFor } from '@/lib/billing/calc'
import { money } from '@/lib/format'
import { Submit } from '@/components/Submit'
import { calculateAll } from './actions'

export default async function Billing({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams
  const f = flash(sp)
  const { sb } = await requirePlatformAdmin()
  const month = billMonth(sp.month), ym = month.slice(0, 7)
  const { orgs, plans, bills } = await loadBilling(sb, month)
  const totals = new Map<string, number>()
  for (const b of bills) totals.set(b.currency, (totals.get(b.currency) ?? 0) + Number(b.total))
  return (
    <main>
      <h1>Billing</h1>
      <p className="sub">Monthly charges for each onboarded organisation. Only counts are read: doctor names, sales and settlement figures stay hidden.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <div className="card row">
        <form className="row" method="get">
          <label className="lbl">Billing month<input className="fld" type="month" name="month" defaultValue={ym} max={billMonth().slice(0, 7)} required /></label>
          <button className="btn auto" type="submit">Show</button>
        </form>
        <form className="auto" action={calculateAll.bind(null, month)}><Submit className="btn pri">Calculate bills</Submit></form>
        <a className="btn auto" href={`/admin/billing/export?month=${ym}`}>Export CSV</a>
      </div>
      <div className="kpis">
        <div className="kpi"><div className="l">Organisations</div><div className="v">{orgs.length}</div><div className="s">{monthName(month)}</div></div>
        {[...totals].map(([c, t]) => <div className="kpi" key={c}><div className="l">{c} total</div><div className="v">{money(t, c)}</div><div className="s">including tax</div></div>)}
        <div className="kpi"><div className="l">Still draft</div><div className="v">{bills.filter(b => b.status === 'draft').length}</div><div className="s">not yet finalised</div></div>
      </div>
      <div className="card scroll"><table>
        <thead><tr><th>Organisation</th><th>Active doctors</th><th>Statements</th><th>Before tax</th><th>Tax</th><th>Total</th><th>Status</th><th>Price plan</th></tr></thead>
        <tbody>
          {orgs.length === 0 && <tr><td colSpan={8} className="empty">No organisations yet.</td></tr>}
          {orgs.map(o => {
            const b = bills.find(x => x.org_id === o.org_id)
            const plan = planFor(plans, o.org_id, month)
            return (
              <tr key={o.org_id}>
                <td><Link href={`/admin/billing/${o.org_id}?month=${ym}`}>{o.name}</Link></td>
                <td>{b ? b.doctors : o.doctors}</td><td>{b ? b.statements : o.statements}</td>
                <td>{b ? money(b.subtotal, b.currency) : '—'}</td><td>{b ? money(b.tax, b.currency) : '—'}</td><td>{b ? <strong>{money(b.total, b.currency)}</strong> : '—'}</td>
                <td><span className={`chip ${b?.status === 'paid' ? 'green' : b?.status === 'finalised' ? 'blue' : b ? 'amber' : ''}`}>{b?.status ?? 'not calculated'}</span></td>
                <td><Link href={`/admin/billing/${o.org_id}/plan`}>{plan ? plan.plan_name : 'Set up'}</Link></td>
              </tr>
            )
          })}
        </tbody>
      </table></div>
    </main>
  )
}
