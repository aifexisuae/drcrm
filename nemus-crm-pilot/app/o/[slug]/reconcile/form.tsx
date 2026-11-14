'use client'
import { useActionState } from 'react'
import { reconcile, type ReconcileResult } from './actions'
import { statusLabel } from '@/lib/reconcile'

const chip = (s: string) => (s === 'match' ? 'chip green' : s === 'differs' ? 'chip red' : 'chip amber')
const fmt = (n: number | null) => (n === null ? '—' : n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))

export default function ReconcileForm({ slug, from, to, cur }: { slug: string; from: string; to: string; cur: string }) {
  const [res, act, pending] = useActionState(reconcile.bind(null, slug), null as ReconcileResult | null)
  return (
    <>
      <form action={act} encType="multipart/form-data" className="card">
        <h2>Compare with your sheet</h2>
        <div className="row">
          <label className="lbl">Period from<input className="fld" type="date" name="from" defaultValue={from} required /></label>
          <label className="lbl">Period to<input className="fld" type="date" name="to" defaultValue={to} required /></label>
          <label className="lbl">Your sheet’s amount is
            <select className="fld" name="basis" defaultValue="business">
              <option value="business">Business value (compare with statement lines)</option>
              <option value="payable">Payable (compare with settlements)</option>
            </select>
          </label>
          <label className="lbl">Tolerance ({cur})<input className="fld" type="number" name="tolerance" step="0.01" min="0" defaultValue="1" /></label>
        </div>
        <div className="row" style={{ marginTop: 14 }}>
          <label className="lbl">Sheet (.csv or .xlsx, max 4 MB)<input className="fld" type="file" name="file" accept=".csv,.xlsx" required /></label>
          <label className="lbl">Amount column name (optional)<input className="fld" name="amount_column" placeholder="auto-detected" /></label>
          <button className="btn pri auto" type="submit" disabled={pending}>{pending ? 'Comparing…' : 'Compare'}</button>
        </div>
        <p className="sub">The sheet needs a <b>Doctor code</b> column and one amount per doctor. Nothing is saved.</p>
      </form>
      {res && !res.ok && <div className="flash error" role="alert">{res.error}</div>}
      {res?.ok && res.lines && res.summary && (
        <div className="card scroll" role="status">
          <h2>Result</h2>
          <p className="sub">
            {res.summary.match} match · {res.summary.differs} differ · {res.summary.only_theirs} only in your sheet · {res.summary.only_app} only in the application.
            {' '}Totals: sheet {fmt(res.theirsTotal ?? 0)}, application {fmt(res.appTotal ?? 0)} (compared on “{res.amountHeader}”).
          </p>
          {res.notes && res.notes.length > 0 && <div className="flash error">{res.notes.slice(0, 8).map((n, i) => <div key={i}>{n}</div>)}</div>}
          <p><a className="btn sm" download="reconciliation.csv" href={'data:text/csv;charset=utf-8,' + encodeURIComponent(res.csv ?? '')}>Download as CSV</a></p>
          <table>
            <thead><tr><th>Doctor code</th><th>Doctor</th><th>Your sheet</th><th>Application</th><th>Difference</th><th>Result</th></tr></thead>
            <tbody>
              {res.lines.slice(0, 1000).map((l, i) => (
                <tr key={i}><td className="mono">{l.code}</td><td>{l.name || <span className="muted">not found</span>}</td><td>{fmt(l.theirs)}</td><td>{fmt(l.app)}</td><td>{fmt(l.diff)}</td><td><span className={chip(l.status)}>{statusLabel(l.status)}</span></td></tr>
              ))}
            </tbody>
          </table>
          {res.lines.length > 1000 && <small>First 1,000 shown. The CSV has every row.</small>}
        </div>
      )}
    </>
  )
}
