import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requirePlatformAdmin, flash } from '@/lib/auth'
import { billMonth, loadBilling } from '@/lib/billing/data'
import { monthName, planFor } from '@/lib/billing/calc'
import { day, money, when } from '@/lib/format'
import { Submit } from '@/components/Submit'
import { addAdjustment, recalculate, removeAdjustment, setStatus } from '../actions'

export default async function BillPage({ params, searchParams }: { params: Promise<{ orgId: string }>; searchParams: Promise<Record<string, string>> }) {
  const { orgId } = await params
  const sp = await searchParams
  const f = flash(sp)
  const { sb } = await requirePlatformAdmin()
  const month = billMonth(sp.month), ym = month.slice(0, 7)
  const { orgs, plans, bills } = await loadBilling(sb, month)
  const org = orgs.find(o => o.org_id === orgId)
  if (!org) notFound()
  const bill = bills.find(b => b.org_id === orgId)
  const plan = bill ? plans.find(p => p.id === bill.plan_id) : planFor(plans, orgId, month)
  const draft = bill?.status === 'draft'
  const running = month >= billMonth()
  return (
    <main>
      <p><Link href={`/admin/billing?month=${ym}`}>← Billing</Link></p>
      <h1>{org.name}</h1>
      <p className="sub">{monthName(month)} · {bill?.status ?? 'not calculated'}{plan ? ` · ${plan.plan_name} v${plan.version}` : ''}{bill ? ` · calculated ${when(bill.calculated_at)}` : ''}{bill?.due_date ? ` · due ${day(bill.due_date)}` : ''}{bill?.paid_ref ? ` · ref ${bill.paid_ref}` : ''}</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {!plan && <div className="flash warn">No price plan covers this month. <Link href={`/admin/billing/${orgId}/plan`}>Set up the price plan</Link>.</div>}
      {draft && running && <div className="flash warn">This month is not over. Finalising now leaves out anything added later in the month.</div>}
      {bill && (
        <div className="card scroll"><table>
          <thead><tr><th>Charge</th><th>Quantity used</th><th>Rate</th><th>Amount</th></tr></thead>
          <tbody>
            {bill.lines.map((l, i) => <tr key={i}><td>{l.label}</td><td>{l.quantity}</td><td>{l.rate}</td><td>{money(l.amount, bill.currency)}</td></tr>)}
            {bill.adjustments.map((a, i) => (
              <tr key={`a${i}`}><td>Adjustment</td><td>{a.reason}</td>
                <td>{draft && <form action={removeAdjustment.bind(null, orgId, month, i)}><Submit className="btn sm danger">Remove</Submit></form>}</td>
                <td>{money(a.amount, bill.currency)}</td></tr>
            ))}
          </tbody>
          <tfoot>
            <tr><td colSpan={3}><strong>Before tax</strong></td><td><strong>{money(bill.subtotal, bill.currency)}</strong></td></tr>
            <tr><td colSpan={3}>Tax {Number(bill.tax_pct)}%</td><td>{money(bill.tax, bill.currency)}</td></tr>
            <tr><td colSpan={3}><strong>Total</strong></td><td><strong>{money(bill.total, bill.currency)}</strong></td></tr>
          </tfoot>
        </table></div>
      )}
      {draft && (
        <form className="card row" action={addAdjustment.bind(null, orgId, month)}>
          <label className="lbl">Amount (minus for discount)<input className="fld" type="number" step="0.01" name="amount" required /></label>
          <label className="lbl">Reason<input className="fld" name="reason" minLength={3} maxLength={120} required /></label>
          <Submit className="btn auto">Add line</Submit>
        </form>
      )}
      <div className="row">
        {draft && <form className="auto" action={setStatus.bind(null, orgId, month, bill.id, 'finalised')}><Submit className="btn pri">Finalise bill</Submit></form>}
        {(!bill || draft) && <form className="auto" action={recalculate.bind(null, orgId, month)}><Submit className="btn">{bill ? 'Recalculate' : 'Calculate bill'}</Submit></form>}
        {bill?.status === 'finalised' && (
          <form className="row auto" action={setStatus.bind(null, orgId, month, bill.id, 'paid')}>
            <label className="lbl">Payment reference<input className="fld" name="ref" maxLength={120} /></label>
            <Submit className="btn pri auto">Mark as paid</Submit>
          </form>
        )}
        {bill && <a className="btn auto" href={`/admin/billing/${orgId}/pdf?month=${ym}`}>Download PDF</a>}
        <Link className="btn auto" href={`/admin/billing/${orgId}/plan`}>Price plan</Link>
      </div>
      <p className="sub">Finalising freezes the counts and rates. Later plan changes do not alter this bill.</p>
    </main>
  )
}
