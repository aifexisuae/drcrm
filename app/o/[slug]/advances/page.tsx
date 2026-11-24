import { pageAllWaves } from '@/lib/parallel'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { people, nameOf } from '@/lib/members'
import { chipClass, day, money, today } from '@/lib/format'
import { recordAdvance, approveAdvance } from './actions'
import { Submit } from '@/components/Submit'
import { SearchSelect } from '@/components/SearchSelect'

export default async function Advances({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/advances`)
  requirePerm(ctx, 'advances.view')
  const manage = can(ctx, 'advances.manage')
  const approve = can(ctx, 'advances.approve')
  const cur = ctx.org.reporting_currency as string
  const [{ data: rows }, { data: apps }, { data: docs }, { data: coms }, team] = await Promise.all([
    pageAllWaves<any>((a, b) => ctx.sb.from('advances').select('id,doctor_id,commitment_id,amount,currency,paid_on,mode,reference,status,entered_by,approved_by').eq('org_id', ctx.org.id).order('paid_on', { ascending: false }).order('id').range(a, b)).then(data => ({ data })),
    ctx.sb.from('advance_applications').select('advance_id,amount').eq('org_id', ctx.org.id),
    pageAllWaves<any>((a, b) => ctx.sb.from('doctors').select('id,code,name').eq('org_id', ctx.org.id).eq('active', true).order('name').order('id').range(a, b)).then(data => ({ data })),
    pageAllWaves<any>((a, b) => ctx.sb.from('commitments').select('id,doctor_id,version,percentage').eq('org_id', ctx.org.id).eq('status', 'approved').order('id').range(a, b)).then(data => ({ data })),
    people(ctx),
  ])
  const docName = (id: string) => { const d = docs?.find(x => x.id === id); return d ? `${d.name} (${d.code})` : id.slice(0, 8) }
  const applied: Record<string, number> = {}
  for (const a of apps ?? []) applied[a.advance_id] = (applied[a.advance_id] ?? 0) + Number(a.amount)
  // Balance per doctor: only approved advances count; deductions already applied to settlements come off.
  const bal: Record<string, { paid: number; used: number; pending: number }> = {}
  for (const a of rows ?? []) {
    const b = (bal[a.doctor_id] ??= { paid: 0, used: 0, pending: 0 })
    if (a.status === 'approved') { b.paid += Number(a.amount); b.used += applied[a.id] ?? 0 } else b.pending += Number(a.amount)
  }
  return (
    <main>
      <h1>Advances</h1>
      <p className="sub">Advances paid to doctors. Each needs a unique payment reference and a second person’s approval, and can be deducted from a settlement only once.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {manage && (
        <form className="card" action={recordAdvance.bind(null, slug)}>
          <h2>Record an advance</h2>
          <div className="row">
            <label className="lbl">Doctor
              <SearchSelect name="doctor_id" required placeholder="Type a doctor’s name or code…" options={(docs ?? []).map(d => ({ value: d.id, label: `${d.name} (${d.code})` }))} />
            </label>
            <label className="lbl">Amount ({cur})<input className="fld" name="amount" type="number" step="0.01" min="0.01" required /></label>
            <label className="lbl">Paid on<input className="fld" type="date" name="paid_on" defaultValue={today()} required /></label>
            <label className="lbl">Mode
              <select className="fld" name="mode" defaultValue="Bank transfer">{['Bank transfer', 'Cheque', 'Cash', 'UPI / online', 'Other'].map(m => <option key={m}>{m}</option>)}</select>
            </label>
          </div>
          <div className="row" style={{ marginTop: 14 }}>
            <label className="lbl">Payment reference<input className="fld" name="reference" required placeholder="UTR / cheque no. / voucher" /></label>
            <label className="lbl">Linked commitment
              <select className="fld" name="commitment_id" defaultValue="">
                <option value="">— none —</option>
                {coms?.map(c => <option key={c.id} value={c.id}>{docName(c.doctor_id)} · v{c.version} · {Number(c.percentage)}%</option>)}
              </select>
            </label>
            <Submit className="btn pri auto">Record advance</Submit>
          </div>
        </form>
      )}

      <div className="card scroll">
        <h2>Advance balance by doctor</h2>
        {!Object.keys(bal).length ? <div className="empty">No advances recorded.</div> : (
          <table>
            <thead><tr><th>Doctor</th><th>Approved advances</th><th>Already deducted</th><th>Remaining</th><th>Awaiting approval</th></tr></thead>
            <tbody>
              {Object.entries(bal).map(([did, b]) => (
                <tr key={did}><td>{docName(did)}</td><td>{money(b.paid, cur)}</td><td>{money(b.used, cur)}</td><td><b>{money(b.paid - b.used, cur)}</b></td><td>{b.pending ? money(b.pending, cur) : '—'}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card scroll">
        <h2>Ledger</h2>
        {!rows?.length ? <div className="empty">Nothing recorded yet.</div> : (
          <table>
            <thead><tr><th>Date</th><th>Doctor</th><th>Amount</th><th>Mode / reference</th><th>Status</th><th>Recorded by</th><th>Approved by</th><th /></tr></thead>
            <tbody>
              {rows.map(a => (
                <tr key={a.id}>
                  <td>{day(a.paid_on)}</td><td>{docName(a.doctor_id)}</td><td>{money(a.amount, a.currency)}</td>
                  <td>{a.mode}<br /><small className="mono">{a.reference}</small></td>
                  <td><span className={chipClass(a.status)}>{a.status}</span>{(applied[a.id] ?? 0) > 0 && <><br /><small>{money(applied[a.id], a.currency)} deducted</small></>}</td>
                  <td>{nameOf(team, a.entered_by)}</td><td>{nameOf(team, a.approved_by)}</td>
                  <td>
                    {a.status === 'pending' && approve && (a.entered_by === ctx.user.id
                      ? <small>You recorded this, so someone else must approve.</small>
                      : <form action={approveAdvance.bind(null, slug)}><input type="hidden" name="id" value={a.id} /><Submit className="btn sm pri">Approve</Submit></form>)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </main>
  )
}

export const maxDuration = 300
