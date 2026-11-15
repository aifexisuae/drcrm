import Link from 'next/link'
import { loadOrg, can, requirePerm } from '@/lib/auth'
import { money } from '@/lib/format'
import { defaultRange, loadReport } from '@/lib/reports'
import { Submit } from '@/components/Submit'

const D = /^\d{4}-\d{2}-\d{2}$/

export default async function Reports({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const sp = await searchParams
  const ctx = await loadOrg(slug, `/o/${slug}/reports`)
  requirePerm(ctx, 'settlements.view')
  const def = defaultRange()
  const from = D.test(sp.from ?? '') ? sp.from : def.from
  const to = D.test(sp.to ?? '') ? sp.to : def.to
  const r = await loadReport(ctx, from, to)
  const cur = r.currency
  const exp = can(ctx, 'reports.export')
  const q = `from=${from}&to=${to}`
  return (
    <main>
      <h1>Reports</h1>
      <p className="sub">Doctor-wise eligible business, entitlement and advances, and distributor business by month. Figures come from the calculated settlements and the matched statement lines. You see only the doctors in your scope.</p>
      <form className="card" method="get">
        <div className="row">
          <label className="lbl">From<input className="fld" type="date" name="from" defaultValue={from} /></label>
          <label className="lbl">To<input className="fld" type="date" name="to" defaultValue={to} /></label>
          <Submit className="btn pri auto">Apply</Submit>
        </div>
      </form>

      <div className="kpis">
        <div className="kpi"><div className="l">Eligible business</div><div className="v">{money(r.totals.eligible, cur)}</div></div>
        <div className="kpi"><div className="l">Entitlement</div><div className="v">{money(r.totals.entitlement, cur)}</div><div className="s">Advances deducted {money(r.totals.advancesDeducted, cur)}</div></div>
        <div className="kpi"><div className="l">Settled (paid)</div><div className="v">{money(r.totals.paid, cur)}</div><div className="s">{r.counts.paid} settlement(s)</div></div>
        <div className="kpi"><div className="l">Still to pay</div><div className="v">{money(r.totals.payable - r.totals.paid, cur)}</div><div className="s">{r.counts.pendingVerification} awaiting verification · {r.counts.pendingApproval} awaiting approval · {r.counts.pendingPayment} awaiting payment · {r.counts.onHold} on hold</div></div>
      </div>

      <div className="card scroll">
        <div className="row"><h2 style={{ margin: 0 }}>Doctor-wise business and settlement</h2>{exp && <a className="btn sm auto" href={`/o/${slug}/reports/export?kind=doctors&${q}`}>Download CSV</a>}</div>
        {!r.doctors.length ? <div className="empty">No settlements in this period.</div> : (
          <table>
            <thead><tr><th>Doctor</th><th>Settlements</th><th>Eligible business</th><th>Entitlement</th><th>Advances deducted</th><th>Other</th><th>Payable</th><th>Paid</th><th>In progress</th></tr></thead>
            <tbody>{r.doctors.map(d => (
              <tr key={d.doctor_id}><td>{d.name} <small>({d.code})</small></td><td>{d.settlements}</td><td>{money(d.eligible, cur)}</td><td>{money(d.entitlement, cur)}</td><td>{money(d.advances, cur)}</td><td>{money(d.other, cur)}</td><td><b>{money(d.payable, cur)}</b></td><td>{money(d.paid, cur)}</td><td>{money(d.inFlight, cur)}</td></tr>
            ))}</tbody>
          </table>
        )}
      </div>

      <div className="card scroll">
        <div className="row"><h2 style={{ margin: 0 }}>Advances and remaining balance</h2>{exp && <a className="btn sm auto" href={`/o/${slug}/reports/export?kind=balances&${q}`}>Download CSV</a>}</div>
        {!r.balances.length ? <div className="empty">No approved advances.</div> : (
          <table>
            <thead><tr><th>Doctor</th><th>Approved advances</th><th>Deducted so far</th><th>Remaining balance</th></tr></thead>
            <tbody>{r.balances.map(b => <tr key={b.doctor_id}><td>{b.name} <small>({b.code})</small></td><td>{money(b.advanced, cur)}</td><td>{money(b.deducted, cur)}</td><td><b>{money(b.remaining, cur)}</b></td></tr>)}</tbody>
          </table>
        )}
      </div>

      {r.distributors && (
        <div className="card scroll">
          <div className="row"><h2 style={{ margin: 0 }}>Distributor business by month</h2>{exp && <a className="btn sm auto" href={`/o/${slug}/reports/export?kind=distributors&${q}`}>Download CSV</a>}</div>
          {!r.distributors.length ? <div className="empty">No statement lines in this period.</div> : (
            <table>
              <thead><tr><th>Month</th><th>Distributor</th><th>Lines</th><th>Invoiced</th><th>Returns / credit notes</th><th>Net</th><th>Not yet matched</th></tr></thead>
              <tbody>{r.distributors.map(d => <tr key={d.distributor_id + d.month}><td>{d.month}</td><td>{d.name}</td><td>{d.lines}</td><td>{money(d.invoiced, cur)}</td><td>{money(d.returns, cur)}</td><td><b>{money(d.net, cur)}</b></td><td>{d.unmatched ? money(d.unmatched, cur) : '—'}</td></tr>)}</tbody>
            </table>
          )}
        </div>
      )}
      <p><small><Link href={`/o/${slug}/settlements`}>Open settlements</Link></small></p>
    </main>
  )
}
