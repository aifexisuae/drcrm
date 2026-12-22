import Link from 'next/link'
import { notFound } from 'next/navigation'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { people, nameOf } from '@/lib/members'
import { mrLoginOn } from '@/lib/workflow'
import { day, money, when } from '@/lib/format'
import { AiButton } from '@/components/AiButton'
import { ProductWiseTable } from '@/components/ProductWiseTable'
import { aggregateProductWise, type PwLine } from '@/lib/statements/productwise'
import {
  recalculate, submitSettlement, returnToDraft, voidSettlement, verifySettlement, approveSettlement, holdSettlement, releaseSettlement,
  authorisePayment, recordPayment, proposeAdjustment, decideAdjustment, openEvidence,
} from '../actions'
import { Submit } from '@/components/Submit'

export const maxDuration = 300

const LABEL: Record<string, string> = { draft: 'Draft', pending_verification: 'Awaiting verification', verified: 'Verified', approved: 'Approved', on_hold: 'On hold', paid: 'Paid', void: 'Void' }
const STEPS = ['draft', 'pending_verification', 'verified', 'approved', 'paid']

export default async function SettlementDetail({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug, id } = await params
  const sp = await searchParams
  const f = flash(sp)
  const fromInbox = sp.from === 'inbox'
  const ctx = await loadOrg(slug, `/o/${slug}/settlements/${id}`)
  requirePerm(ctx, 'settlements.view')
  const { sb, org, user } = ctx
  const { data: s } = await sb.from('settlements').select('*').eq('id', id).eq('org_id', org.id).maybeSingle()
  if (!s) notFound()
  const admin = supabaseAdmin()   // read-only joins to statement lines the viewer may not hold a statements permission for
  const [{ data: doc }, { data: rule }, { data: com }, { data: sl }, { data: apps }, { data: adjs }, { data: appr }, team] = await Promise.all([
    sb.from('doctors').select('code,name,country,mr_user_id,asm_user_id').eq('id', s.doctor_id).maybeSingle(),
    supabaseAdmin().from('rule_versions').select('version,business_base,credit_notes_deducted').eq('id', s.rule_version_id).maybeSingle(),
    sb.from('commitments').select('version,percentage').eq('id', s.commitment_id).maybeSingle(),
    sb.from('settlement_lines').select('line_id,pharmacy_id,gross,returns,collected,eligible').eq('settlement_id', id).eq('org_id', org.id),
    sb.from('advance_applications').select('advance_id,amount').eq('settlement_id', id).eq('org_id', org.id),
    sb.from('manual_adjustments').select('id,amount,reason,status,proposed_by,approved_by,created_at').eq('settlement_id', id).eq('org_id', org.id).order('created_at'),
    sb.from('settlement_approvals').select('id,step,decision,user_id,comment,decided_at').eq('settlement_id', id).eq('org_id', org.id).order('id'),
    people(ctx),
  ])
  const lineIds = (sl ?? []).map(l => l.line_id)
  const lineInfo: Record<string, { invoice_ref: string; txn_date: string; doc_type: string }> = {}
  const pwLines: PwLine[] = []
  for (let i = 0; i < lineIds.length; i += 200) {
    const { data } = await admin.from('statement_lines').select('id,invoice_ref,txn_date,doc_type,product_id,pharmacy_id,distributor_id,quantity,free_quantity,ptr_value,nrv_value,value').in('id', lineIds.slice(i, i + 200))
    for (const l of data ?? []) { lineInfo[l.id] = l; if (l.product_id) pwLines.push(l as PwLine) }
  }
  const pw = aggregateProductWise(pwLines)
  const pwProducts: Record<string, { code: string; name: string; pack: string | null }> = {}
  const pwDists: Record<string, string> = {}
  if (pw.rows.length) {
    const { data: pp } = await admin.from('products').select('id,code,name,pack').eq('org_id', org.id).in('id', [...new Set(pw.rows.map(r => r.product_id))].slice(0, 1000))
    for (const p of pp ?? []) pwProducts[p.id] = { code: p.code, name: p.name, pack: p.pack }
    const { data: dd } = await admin.from('distributors').select('id,name').eq('org_id', org.id)
    for (const d of dd ?? []) pwDists[d.id] = d.name
  }
  const phIds = [...new Set((sl ?? []).map(l => l.pharmacy_id))]
  const { data: phs } = phIds.length ? await sb.from('pharmacies').select('id,registered_name').in('id', phIds) : { data: [] as { id: string; registered_name: string }[] }
  const pn = (pid: string) => phs?.find(p => p.id === pid)?.registered_name ?? pid.slice(0, 8)
  const advIds = (apps ?? []).map(a => a.advance_id)
  const { data: advs } = advIds.length ? await sb.from('advances').select('id,reference,paid_on').in('id', advIds) : { data: [] as { id: string; reference: string; paid_on: string }[] }

  const perPharmacy: Record<string, { gross: number; returns: number; collected: number; eligible: number; n: number }> = {}
  for (const l of sl ?? []) {
    const p = (perPharmacy[l.pharmacy_id] ??= { gross: 0, returns: 0, collected: 0, eligible: 0, n: 0 })
    p.gross += Number(l.gross); p.returns += Number(l.returns); p.collected += Number(l.collected); p.eligible += Number(l.eligible); p.n++
  }
  const cur = s.currency as string
  const isMaker = s.created_by === user.id
  const lastDecision = (step: string) => [...(appr ?? [])].reverse().find(a => a.step === step && (!s.submitted_at || a.decided_at >= s.submitted_at))
  const mrOn = mrLoginOn(org)   // MR approval is off unless the organisation switches it on
  const asmDone = lastDecision('asm')?.decision === 'approved', mrDone = lastDecision('mr')?.decision === 'approved'
  const myStep: 'asm' | 'mr' | null =
    s.status === 'pending_verification'
      ? (can(ctx, 'settlements.verify_asm') && doc?.asm_user_id === user.id && !asmDone ? 'asm'
        : mrOn && can(ctx, 'settlements.verify_mr') && doc?.mr_user_id === user.id && !mrDone ? 'mr' : null)
      : null
  const approvedAdj = (adjs ?? []).filter(a => a.status === 'approved').reduce((t, a) => t + Number(a.amount), 0)

  return (
    <main>
      <p>{fromInbox ? <Link href={`/o/${slug}/inbox`}>← Back to Approval inbox</Link> : <Link href={`/o/${slug}/settlements`}>← All settlements</Link>}</p>
      <h1>{doc?.name} <small>({doc?.code})</small></h1>
      <p className="sub">{day(s.period_start)} – {day(s.period_end)} · <span className={s.status === 'paid' || s.status === 'approved' ? 'chip green' : s.status === 'on_hold' ? 'chip red' : 'chip amber'}>{LABEL[s.status]}</span> · <Link href={`/o/${slug}/settlements/${id}/print`}>Printable statement</Link> · <a href={`/o/${slug}/settlements/${id}/export`}>Download CSV</a></p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {s.status === 'on_hold' && <div className="flash error">On hold: {s.hold_reason}</div>}

      <div className="card">
        <h2>Progress</h2>
        <p>{STEPS.map((st, i) => {
          const at = STEPS.indexOf(s.status === 'on_hold' ? 'approved' : s.status)
          return <span key={st} className={i <= at ? 'chip green' : 'chip'} style={{ marginRight: 8 }}>{i + 1}. {LABEL[st]}</span>
        })}</p>
      </div>

      <div className="kpis">
        <div className="kpi"><div className="l">Eligible business</div><div className="v">{money(s.eligible_business, cur)}</div><div className="s">Rule v{rule?.version}: {rule?.business_base}{rule?.business_base === 'net' ? (rule.credit_notes_deducted ? ', credit notes deducted' : ', credit notes not deducted') : ''}</div></div>
        <div className="kpi"><div className="l">Entitlement</div><div className="v">{money(s.entitlement, cur)}</div><div className="s">{Number(s.percentage)}% (commitment v{com?.version})</div></div>
        <div className="kpi"><div className="l">Advances deducted</div><div className="v">{money(s.advances_applied, cur)}</div><div className="s">Other deductions {money(s.other_deductions, cur)}</div></div>
        <div className="kpi"><div className="l">Payable</div><div className="v">{money(s.payable, cur)}</div><div className="s">{s.status === 'paid' ? `Paid ${day(s.paid_on)} · ${s.payment_mode} · ${s.payment_reference}` : 'Entitlement − advances − other deductions'}</div></div>
      </div>

      {/* ---- actions for the current state ---- */}
      <div className="card">
        <h2>What happens next</h2>
        {s.status === 'draft' && (
          <>
            <p>Review the figures below. Anyone with calculate rights can refresh them from the latest approved data, then submit to the doctor’s ASM{mrOn ? ' and MR' : ''}.</p>
            {can(ctx, 'settlements.calculate') && (
              <div className="row">
                <form className="auto" action={recalculate.bind(null, slug)}><input type="hidden" name="id" value={id} /><Submit className="btn">Recalculate</Submit></form>
                <form className="auto" action={submitSettlement.bind(null, slug)}><input type="hidden" name="id" value={id} /><Submit className="btn pri">Submit for verification</Submit></form>
                <form className="auto" action={voidSettlement.bind(null, slug)}><input type="hidden" name="id" value={id} /><Submit className="btn danger">Void</Submit></form>
              </div>
            )}
          </>
        )}
        {s.status === 'pending_verification' && (
          <>
            <p>ASM: <b>{nameOf(team, doc?.asm_user_id)}</b> {asmDone ? <span className="chip green">confirmed</span> : <span className="chip amber">waiting</span>} {mrOn && <> · MR: <b>{nameOf(team, doc?.mr_user_id)}</b> {mrDone ? <span className="chip green">confirmed</span> : <span className="chip amber">waiting</span>}</>}</p>
            {myStep ? (
              <form action={verifySettlement.bind(null, slug)}>{fromInbox && <input type="hidden" name="from" value="inbox" />}
                <input type="hidden" name="id" value={id} /><input type="hidden" name="step" value={myStep} />
                <label className="lbl">Comment (required if you do not confirm)<input className="fld" name="comment" maxLength={500} placeholder="e.g. Chemist X volume looks too high" /></label>
                <div className="row" style={{ marginTop: 12 }}>
                  <Submit className="btn pri auto" name="decision" value="approved">Confirm the business as {myStep.toUpperCase()}</Submit>
                  <Submit className="btn danger auto" name="decision" value="discrepancy">Report a discrepancy</Submit>
                </div>
              </form>
            ) : <p><small>Only the doctor’s assigned ASM{mrOn ? ' and MR' : ''} can confirm. Others can only watch.</small></p>}
            {can(ctx, 'settlements.calculate') && <form style={{ marginTop: 12 }} action={returnToDraft.bind(null, slug)}>{fromInbox && <input type="hidden" name="from" value="inbox" />}<input type="hidden" name="id" value={id} /><Submit className="btn sm">Withdraw to draft</Submit></form>}
          </>
        )}
        {s.status === 'verified' && (
          <>
            <p>Both the ASM and the MR confirmed the business. {can(ctx, 'settlements.approve') ? '' : 'Waiting for an approver.'}</p>
            <div className="row">
              {can(ctx, 'settlements.approve') && (isMaker
                ? <p className="auto"><small>You created this settlement, so someone else must approve it.</small></p>
                : <form className="auto" action={approveSettlement.bind(null, slug)}>{fromInbox && <input type="hidden" name="from" value="inbox" />}<input type="hidden" name="id" value={id} /><Submit className="btn pri">Approve settlement</Submit></form>)}
            </div>
          </>
        )}
        {s.status === 'approved' && (
          <>
            <p>Approved by {nameOf(team, s.approved_by)} on {when(s.approved_at)}. {s.authorised_by ? <>Payment authorised by <b>{nameOf(team, s.authorised_by)}</b>.</> : 'Waiting for a third person to authorise the payment.'}</p>
            {!s.authorised_by && can(ctx, 'settlements.authorise_payment') && (
              (isMaker || s.approved_by === user.id)
                ? <small>You created or approved this settlement, so someone else must authorise the payment.</small>
                : <form action={authorisePayment.bind(null, slug)}>{fromInbox && <input type="hidden" name="from" value="inbox" />}<input type="hidden" name="id" value={id} /><Submit className="btn pri">Authorise payment</Submit></form>)}
            {s.authorised_by && can(ctx, 'settlements.record_payment') && (
              <form action={recordPayment.bind(null, slug)} encType="multipart/form-data">
                <input type="hidden" name="id" value={id} />
                <div className="row">
                  <label className="lbl">Payment reference<input className="fld" name="payment_reference" required placeholder="UTR / cheque no." /></label>
                  <label className="lbl">Mode<select className="fld" name="payment_mode" defaultValue="Bank transfer">{['Bank transfer', 'Cheque', 'Cash', 'UPI / online', 'Other'].map(m => <option key={m}>{m}</option>)}</select></label>
                  <label className="lbl">Paid on<input className="fld" type="date" name="paid_on" required defaultValue={new Date().toISOString().slice(0, 10)} /></label>
                  <label className="lbl">Acknowledgement (optional)<input className="fld" type="file" name="ack" /></label>
                  <Submit className="btn pri auto">Record payment</Submit>
                </div>
              </form>)}
          </>
        )}
        {s.status === 'paid' && (
          <div><p>Paid on {day(s.paid_on)} by {s.payment_mode}, reference <span className="mono">{s.payment_reference}</span>. Authorised by {nameOf(team, s.authorised_by)}.</p>
            {s.acknowledgement_path && <form action={openEvidence.bind(null, slug)}><input type="hidden" name="settlement_id" value={id} /><input type="hidden" name="kind" value="ack" /><Submit className="btn sm">Open acknowledgement</Submit></form>}</div>
        )}
        {s.status === 'void' && <p>This settlement was voided. Its statement lines and advances are free to use again.</p>}
        {['verified', 'approved'].includes(s.status) && (can(ctx, 'settlements.approve') || can(ctx, 'compliance.approve')) && (
          <form style={{ marginTop: 14 }} action={holdSettlement.bind(null, slug)}>{fromInbox && <input type="hidden" name="from" value="inbox" />}
            <input type="hidden" name="id" value={id} />
            <div className="row"><label className="lbl">Place on hold (reason)<input className="fld" name="reason" minLength={5} required /></label><Submit className="btn danger auto">Hold</Submit></div>
          </form>)}
        {s.status === 'on_hold' && (can(ctx, 'settlements.approve') || can(ctx, 'compliance.approve')) && (
          <form action={releaseSettlement.bind(null, slug)}>{fromInbox && <input type="hidden" name="from" value="inbox" />}<input type="hidden" name="id" value={id} /><Submit className="btn pri">Release hold</Submit></form>)}
      </div>

      {can(ctx, 'ai.use') && (
        <div className="card">
          <h2>AI help</h2>
          <p className="sub">Plain-language help built from this settlement’s own figures. It never changes anything.</p>
          <AiButton slug={slug} mode="explain" id={id} label="Explain this settlement" />
          {['pending_verification', 'verified', 'approved'].includes(s.status) && <AiButton slug={slug} mode="reminder" id={id} label="Draft a reminder" copy />}
        </div>
      )}

      <div className="card scroll">
        <h2>Business by chemist</h2>
        <table>
          <thead><tr><th>Chemist</th><th>Lines</th><th>Invoiced</th><th>Returns / credit notes</th><th>Collected</th><th>Eligible</th></tr></thead>
          <tbody>
            {Object.entries(perPharmacy).map(([pid, p]) => (
              <tr key={pid}><td>{pn(pid)}</td><td>{p.n}</td><td>{money(p.gross, cur)}</td><td>{money(p.returns, cur)}</td><td>{money(p.collected, cur)}</td><td><b>{money(p.eligible, cur)}</b></td></tr>
            ))}
          </tbody>
        </table>
        <details style={{ marginTop: 12 }}><summary>Show all {sl?.length ?? 0} statement lines</summary>
          <table>
            <thead><tr><th>Date</th><th>Document</th><th>Chemist</th><th>Type</th><th>Eligible</th></tr></thead>
            <tbody>
              {(sl ?? []).slice(0, 500).map(l => {
                const i = lineInfo[l.line_id]
                return <tr key={l.line_id}><td>{day(i?.txn_date)}</td><td className="mono">{i?.invoice_ref}</td><td>{pn(l.pharmacy_id)}</td><td>{i?.doc_type}</td><td>{money(l.eligible, cur)}</td></tr>
              })}
            </tbody>
          </table>
          {(sl?.length ?? 0) > 500 && <small>First 500 shown. The CSV has every line.</small>}
        </details>
      </div>

      {pw.rows.length > 0 && (
        <div className="card scroll">
          <h2>Product-wise purchase</h2>
          <p className="sub">The products behind this settlement’s business, from stock and sale statements. Free quantity is shown for information and is not counted in the payable.</p>
          <ProductWiseTable rows={pw.rows} totals={pw.totals} products={pwProducts} pharmacies={Object.fromEntries((phs ?? []).map(p => [p.id, p.registered_name]))} distributors={pwDists} currency={cur} />
        </div>
      )}

      <div className="card scroll">
        <h2>Advances deducted</h2>
        {!apps?.length ? <div className="empty">No advances deducted.</div> : (
          <table><thead><tr><th>Advance reference</th><th>Paid on</th><th>Deducted here</th></tr></thead>
            <tbody>{apps.map(a => { const v = advs?.find(x => x.id === a.advance_id); return <tr key={a.advance_id}><td className="mono">{v?.reference}</td><td>{day(v?.paid_on)}</td><td>{money(a.amount, cur)}</td></tr> })}</tbody></table>
        )}
      </div>

      <div className="card scroll">
        <h2>Manual adjustments</h2>
        <p className="sub">Positive amounts are deducted from the payable; negative amounts add to it. Each needs a reason, supporting evidence and a different person’s approval. Approved total: {money(approvedAdj, cur)}.</p>
        {!adjs?.length ? <div className="empty">None.</div> : (
          <table>
            <thead><tr><th>Amount</th><th>Reason</th><th>Status</th><th>Proposed by</th><th>Approved by</th><th /></tr></thead>
            <tbody>
              {adjs.map(a => (
                <tr key={a.id}>
                  <td>{money(a.amount, cur)}</td><td>{a.reason}</td><td><span className={a.status === 'approved' ? 'chip green' : a.status === 'pending' ? 'chip amber' : 'chip'}>{a.status}</span></td>
                  <td>{nameOf(team, a.proposed_by)}</td><td>{nameOf(team, a.approved_by)}</td>
                  <td>
                    <form style={{ display: 'inline' }} action={openEvidence.bind(null, slug)}><input type="hidden" name="settlement_id" value={id} /><input type="hidden" name="kind" value="adj" /><input type="hidden" name="id" value={a.id} /><Submit className="btn sm">Evidence</Submit></form>
                    {a.status === 'pending' && s.status === 'draft' && can(ctx, 'settlements.approve') && (a.proposed_by === user.id
                      ? <small> You proposed this.</small>
                      : <>
                        <form style={{ display: 'inline' }} action={decideAdjustment.bind(null, slug)}><input type="hidden" name="id" value={a.id} /><input type="hidden" name="settlement_id" value={id} /><input type="hidden" name="decision" value="approved" /><Submit className="btn sm pri">Approve</Submit></form>{' '}
                        <form style={{ display: 'inline' }} action={decideAdjustment.bind(null, slug)}><input type="hidden" name="id" value={a.id} /><input type="hidden" name="settlement_id" value={id} /><input type="hidden" name="decision" value="rejected" /><Submit className="btn sm">Reject</Submit></form>
                      </>)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {s.status === 'draft' && can(ctx, 'settlements.calculate') && (
          <form action={proposeAdjustment.bind(null, slug)} encType="multipart/form-data" style={{ marginTop: 16 }}>
            <input type="hidden" name="id" value={id} />
            <div className="row">
              <label className="lbl">Amount ({cur})<input className="fld" name="amount" type="number" step="0.01" required /></label>
              <label className="lbl">Reason<input className="fld" name="reason" minLength={5} required /></label>
              <label className="lbl">Evidence<input className="fld" type="file" name="evidence" required /></label>
              <Submit className="btn auto">Propose adjustment</Submit>
            </div>
          </form>)}
      </div>

      <div className="card scroll">
        <h2>Verification and decision trail</h2>
        {!appr?.length ? <div className="empty">No confirmations yet.</div> : (
          <table><thead><tr><th>When</th><th>Step</th><th>Who</th><th>Decision</th><th>Comment</th></tr></thead>
            <tbody>{appr.map(a => <tr key={a.id}><td>{when(a.decided_at)}</td><td>{a.step.toUpperCase()}</td><td>{nameOf(team, a.user_id)}</td><td><span className={a.decision === 'approved' ? 'chip green' : 'chip red'}>{a.decision}</span></td><td>{a.comment ?? '—'}</td></tr>)}</tbody></table>
        )}
        <p><small>Created by {nameOf(team, s.created_by)} · every change is also written to the tamper-evident <Link href={`/o/${slug}/audit`}>audit log</Link>.</small></p>
      </div>
    </main>
  )
}
