import { pageAllWaves } from '@/lib/parallel'
import Link from 'next/link'
import { Fragment, Suspense } from 'react'
import { KeepScroll } from '@/components/KeepScroll'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { chipClass, day, money } from '@/lib/format'
import { calculateSettlement, askPayoutReview, submitSettlement } from './actions'
import { Submit } from '@/components/Submit'
import { ApprovalProgress } from '@/components/ApprovalProgress'
import { approvalProgress } from '@/lib/settlements/progress'
import { recentQuarters } from '@/lib/settlements/calc'
import { loadSettings } from '@/lib/workflow'
import { people, nameOf } from '@/lib/members'
import { chunk, mapPool } from '@/lib/parallel'

export const maxDuration = 300

const STATUS_CHIP: Record<string, string> = { draft: 'chip', pending_verification: 'chip amber', verified: 'chip blue', approved: 'chip green', on_hold: 'chip red', paid: 'chip green', void: 'chip' }
const LABEL: Record<string, string> = { draft: 'Draft', pending_verification: 'Awaiting ASM / MR', verified: 'Verified', approved: 'Approved', on_hold: 'On hold', paid: 'Paid', void: 'Void' }

export default async function Settlements({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const sp = await searchParams
  const f = flash(sp)
  const ctx = await loadOrg(slug, `/o/${slug}/settlements`)
  requirePerm(ctx, 'settlements.view')
  const calc = can(ctx, 'settlements.calculate')
  const status = sp.status && LABEL[sp.status] ? sp.status : ''
  let q = ctx.sb.from('settlements').select('id,doctor_id,period_start,period_end,status,eligible_business,percentage,entitlement,advances_applied,payable,currency,created_at,submitted_at,approved_by,approved_at,authorised_by,authorised_at,paid_on,payment_mode').eq('org_id', ctx.org.id).order('created_at', { ascending: false }).limit(200)
  if (status) q = q.eq('status', status)
  const [{ data: rows }, { data: docs }] = await Promise.all([
    q,
    pageAllWaves<any>((a, b) => ctx.sb.from('doctors').select('id,code,name,asm_user_id,mr_user_id').eq('org_id', ctx.org.id).eq('active', true).order('name').order('id').range(a, b)).then(data => ({ data })),
  ])
  // Where each settlement stands in its approval chain (who confirmed, who it is waiting for).
  const [wf, team] = await Promise.all([loadSettings(ctx.sb, ctx.org.id), people(ctx)])
  const approvals = new Map<string, { step: string; decision: string; decided_at: string }[]>()
  await mapPool(chunk((rows ?? []).filter(r => r.status !== 'draft' || r.submitted_at).map(r => r.id as string), 100), 4, async part => {
    const { data } = await ctx.sb.from('settlement_approvals').select('settlement_id,step,decision,decided_at').eq('org_id', ctx.org.id).in('settlement_id', part)
    for (const a of data ?? []) (approvals.get(a.settlement_id) ?? approvals.set(a.settlement_id, []).get(a.settlement_id)!).push(a)
  })
  const progressOf = (r: NonNullable<typeof rows>[number]) => {
    const d = docs?.find(x => x.id === r.doctor_id)
    return approvalProgress(r, approvals.get(r.id) ?? [], { asm: wf.asm.enabled, mr: wf.mr.enabled },
      { asm: nameOf(team, d?.asm_user_id) || 'not assigned', mr: nameOf(team, d?.mr_user_id) || 'not assigned', approver: nameOf(team, r.approved_by), authoriser: nameOf(team, r.authorised_by) }, day)
  }
  const dn = (id: string) => { const d = docs?.find(x => x.id === id); return d ? `${d.name} (${d.code})` : id.slice(0, 8) }
  const { data: packs } = calc ? await ctx.sb.from('payout_review_packs').select('id,doctor_id,period_start,period_end,pack,narrative,refreshed_at').eq('org_id', ctx.org.id).order('refreshed_at', { ascending: false }).limit(10) : { data: null }
  const thisMonth = new Date().toISOString().slice(0, 7)
  return (
    <main>
      <h1>Settlements</h1>
      <p className="sub">One settlement per doctor and period: eligible business × commitment %, less advances, verified by the doctor’s ASM and MR, approved, authorised and paid by three different people.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}

      {calc && (
        <form className="card" action={calculateSettlement.bind(null, slug)}>
          <h2>Calculate a settlement</h2>
          <p className="sub">Uses only matched statement lines for chemists with an approved mapping, the active business rule and the doctor’s approved commitment. Leave Doctor on “All doctors” to calculate every active doctor for the period in one go; doctors that already have a settlement, or have no business, are skipped. With a Month, quarterly doctors are skipped; with a Quarter, only quarterly doctors are calculated.</p>
          <div className="row">
            <label className="lbl">Doctor
              <select className="fld" name="doctor_id" defaultValue="">
                <option value="">All doctors</option>
                {docs?.map(d => <option key={d.id} value={d.id}>{d.name} ({d.code})</option>)}
              </select>
            </label>
            <label className="lbl">Month<input className="fld" type="month" name="month" defaultValue={thisMonth} /></label>
            <label className="lbl">or Quarter (quarterly doctors)
              <select className="fld" name="quarter" defaultValue="">
                <option value="">None, use Month</option>
                {recentQuarters(new Date().toISOString().slice(0, 10)).map(q => <option key={q.value} value={q.value}>{q.label}</option>)}
              </select>
            </label>
            <Submit className="btn pri auto">Calculate draft(s)</Submit>
          </div>
          <details style={{ marginTop: 12 }}><summary>Use a custom period instead</summary>
            <div className="row" style={{ marginTop: 10 }}>
              <label className="lbl">From<input className="fld" type="date" name="period_start" /></label>
              <label className="lbl">To<input className="fld" type="date" name="period_end" /></label>
            </div>
            <small>If you fill both dates, clear the Month field above.</small>
          </details>
        </form>
      )}

      {calc && (
        <div className="card">
          <h2>AI review pack</h2>
          <p className="sub">The Payout Review agent explains one doctor’s period: figures from the calculator, what blocks payment, and how it compares with the last settlement. It saves a review note only. It never creates, approves or pays a settlement. Switch it on under AI agents.</p>
          <form action={askPayoutReview.bind(null, slug)} className="row">
            <label className="lbl">Doctor
              <select className="fld" name="doctor_id" required defaultValue="">
                <option value="" disabled>Choose a doctor</option>
                {docs?.map(d => <option key={d.id} value={d.id}>{d.name} ({d.code})</option>)}
              </select>
            </label>
            <label className="lbl">Month<input className="fld" type="month" name="month" defaultValue={thisMonth} /></label>
            <label className="lbl">or Quarter (quarterly doctors)
              <select className="fld" name="quarter" defaultValue="">
                <option value="">None, use Month</option>
                {recentQuarters(new Date().toISOString().slice(0, 10)).map(q => <option key={q.value} value={q.value}>{q.label}</option>)}
              </select>
            </label>
            <Submit className="btn auto">Ask AI agent to review</Submit>
          </form>
          {!!packs?.length && (
            <table style={{ marginTop: 12 }}>
              <thead><tr><th>Doctor</th><th>Period</th><th>Payable (preview)</th><th>Blockers</th><th>Agent’s note</th><th>Prepared</th></tr></thead>
              <tbody>
                {packs.map((k: any) => (
                  <tr key={k.id}>
                    <td>{dn(k.doctor_id)}</td>
                    <td>{day(k.period_start)} to {day(k.period_end)}</td>
                    <td>{k.pack?.calculation?.calculable ? money(k.pack.calculation.payable, k.pack.calculation.currency) : 'Not calculable'}</td>
                    <td>{k.pack?.blockers?.length ? <ul style={{ margin: 0, paddingLeft: 16 }}>{k.pack.blockers.map((b: string, i: number) => <li key={i}>{b}</li>)}</ul> : 'None found'}</td>
                    <td>{k.narrative}</td>
                    <td>{day(k.refreshed_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <small>A pack is a snapshot. If statements or mappings change afterwards, ask again before relying on it.</small>
        </div>
      )}

      <div className="card scroll">
        <Suspense fallback={null}><KeepScroll /></Suspense>
        <div className="row" style={{ marginBottom: 10 }}>
          <h2 style={{ margin: 0 }}>All settlements</h2>
          <div className="auto">
            {['', ...Object.keys(LABEL)].map(s => (
              <Link key={s} className={`btn sm ${status === s ? 'pri' : ''}`} style={{ marginRight: 6 }} href={s ? `/o/${slug}/settlements?status=${s}` : `/o/${slug}/settlements`}>{s ? LABEL[s] : 'All'}</Link>
            ))}
          </div>
        </div>
        {!rows?.length ? <div className="empty">No settlements{status ? ' in this state' : ' yet'}.</div> : (
          <table>
            <thead><tr><th>Doctor</th><th>Period</th><th>Eligible business</th><th>%</th><th>Entitlement</th><th>Advances</th><th>Payable</th><th>Status</th></tr></thead>
            <tbody>
              {rows.map(r => (
                <Fragment key={r.id}>
                <tr>
                  <td><Link href={`/o/${slug}/settlements/${r.id}`}>{dn(r.doctor_id)}</Link></td>
                  <td>{day(r.period_start)} – {day(r.period_end)}</td>
                  <td>{money(r.eligible_business, r.currency)}</td><td>{Number(r.percentage)}%</td>
                  <td>{money(r.entitlement, r.currency)}</td><td>{money(r.advances_applied, r.currency)}</td>
                  <td><b>{money(r.payable, r.currency)}</b></td>
                  <td><span className={STATUS_CHIP[r.status] ?? chipClass(r.status)}>{LABEL[r.status] ?? r.status}</span></td>
                </tr>
                <tr className="apv-row">
                  <td colSpan={8}>
                    <ApprovalProgress p={progressOf(r)}>
                      {calc && r.status === 'draft' && (
                        <form action={submitSettlement.bind(null, slug)} data-keep-scroll>
                          <input type="hidden" name="id" value={r.id} /><input type="hidden" name="from" value="list" />
                          <Submit className="btn sm pri">Submit for verification</Submit>
                        </form>
                      )}
                    </ApprovalProgress>
                  </td>
                </tr>
                </Fragment>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </main>
  )
}
