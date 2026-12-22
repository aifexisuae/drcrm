'use server'
import { flushSoon } from '@/lib/notify-outbox'
import { z } from 'zod'
import { pageAllWaves } from '@/lib/parallel'
import { approveStep, approveMany, loadSettings, maySelfApprove, waitingMessage, needsApproval } from '@/lib/workflow'
import { redirect } from 'next/navigation'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'
import { monthRange, parseQuarter } from '@/lib/settlements/calc'
import { buildSettlement, saveSettlement } from '@/lib/settlements/service'
import { storeEvidence } from '@/lib/evidence'
import { supabaseAdmin } from '@/lib/supabase/admin'

const Id = z.string().uuid()
const Date_ = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

const list = (slug: string) => `/o/${slug}/settlements`
const one = (slug: string, id: string) => `/o/${slug}/settlements/${id}`

/** When the page was opened from the Approval inbox, a finished decision goes back to the inbox so the next item can be handled. */
const after = (slug: string, fd: FormData, path: string) => (fd.get('from') === 'inbox' ? `/o/${slug}/inbox` : path)

export async function calculateSettlement(slug: string, fd: FormData) {
  const path = list(slug)
  const { sb, org } = await loadOrg(slug, path)
  const raw = fields(fd)
  const doctorId = Id.safeParse(raw.doctor_id)
  let start = raw.period_start, end = raw.period_end
  // Explicit dates win over the month box, which always holds a default.
  const custom = !!(start && end)
  const quarter = !custom ? parseQuarter(raw.quarter) : null
  if (!custom && raw.quarter && !quarter) back(path, 'error', 'Choose a valid quarter.')
  if (quarter) { start = quarter.start; end = quarter.end }
  else if (raw.month && !custom) { const r = monthRange(raw.month); if (r) { start = r.start; end = r.end } }
  if (!Date_.safeParse(start).success || !Date_.safeParse(end).success) back(path, 'error', 'Choose a month (or a start and end date).')
  try { await assertPerm(sb, org.id, 'settlements.calculate') } catch (e) { back(path, 'error', (e as Error).message) }
  if (!doctorId.success) {
    // No doctor chosen: work out every active doctor you can see for this period.
    const t0 = Date.now()
    const docs = await pageAllWaves<{ id: string; code: string; settlement_cycle: string }>((a, b) => sb.from('doctors').select('id,code,settlement_cycle').eq('org_id', org.id).eq('active', true).order('code').order('id').range(a, b))
    if (!docs?.length) back(path, 'error', 'There are no active doctors to calculate.')
    // Doctors that cannot be calculated anyway are set aside up front with two cheap queries, so they do not use up the time limit.
    const page = async <T,>(q: (a: number, b: number) => PromiseLike<{ data: T[] | null }>): Promise<T[]> => {
      const out: T[] = []
      for (let n = 0; ; n += 1000) { const { data } = await q(n, n + 999); out.push(...(data ?? [])); if (!data || data.length < 1000) break }
      return out
    }
    const [coms, maps] = await Promise.all([
      page<{ doctor_id: string; start_date: string; end_date: string | null }>((a, b) => sb.from('commitments').select('doctor_id,start_date,end_date').eq('org_id', org.id).eq('status', 'approved').order('id').range(a, b)),
      page<{ doctor_id: string }>((a, b) => sb.from('doctor_pharmacy_map').select('doctor_id').eq('org_id', org.id).eq('status', 'approved').order('id').range(a, b)),
    ])
    // Only doctors whose approved chemists actually have matched business in the period need the full (slow) calculation.
    const admin = supabaseAdmin()
    const [pmaps, lp] = await Promise.all([
      page<{ doctor_id: string; pharmacy_id: string }>((a, b) => admin.from('doctor_pharmacy_map').select('doctor_id,pharmacy_id').eq('org_id', org.id).eq('status', 'approved').order('id').range(a, b)),
      page<{ pharmacy_id: string | null }>((a, b) => admin.from('statement_lines').select('pharmacy_id').eq('org_id', org.id).eq('match_status', 'matched').gte('txn_date', start).lte('txn_date', end).not('pharmacy_id', 'is', null).order('id').range(a, b)),
    ])
    const busy = new Set(lp.map(l => l.pharmacy_id as string))
    const hasBiz = new Set(pmaps.filter(m => busy.has(m.pharmacy_id)).map(m => m.doctor_id))
    const hasCom = new Set(coms.filter(c => c.start_date <= end && (!c.end_date || c.end_date >= start)).map(c => c.doctor_id))
    const hasMap = new Set(maps.map(m => m.doctor_id))
    let wrongCycle = 0, made = 0, existing = 0, nothing = 0, left = 0, noCom = 0, noMap = 0
    const failed: string[] = []
    for (const d of docs) {
      if ((d.settlement_cycle === 'quarterly') !== !!quarter) { wrongCycle++; continue }
      if (!hasCom.has(d.id)) { noCom++; continue }
      if (!hasMap.has(d.id)) { noMap++; continue }
      if (!hasBiz.has(d.id)) { nothing++; continue }
      if (Date.now() - t0 > 45000) { left++; continue }
      const { data: dup } = await sb.from('settlements').select('id').eq('org_id', org.id).eq('doctor_id', d.id).eq('period_start', start).eq('period_end', end).neq('status', 'void').maybeSingle()
      if (dup) { existing++; continue }
      try {
        const o = { doctorId: d.id, start, end }
        const built = await buildSettlement({ sb, org } as never, o)
        if (!built.calc.lines.length && Number(built.calc.eligible_business) === 0) { nothing++; continue }
        await saveSettlement({ sb, org } as never, o, built)
        made++
      } catch (e) {
        if ((e as Error).message.startsWith('No eligible business found')) nothing++
        else failed.push(`${d.code}: ${friendly((e as Error).message)}`)
      }
    }
    const parts = [`${made} draft settlement${made === 1 ? '' : 's'} calculated`]
    if (existing) parts.push(`${existing} already existed`)
    if (wrongCycle) parts.push(`${wrongCycle} skipped: ${quarter ? 'settled monthly' : 'settled quarterly, use the Quarter box'}`)
    if (nothing) parts.push(`${nothing} had no business in the period`)
    if (noCom) parts.push(`${noCom} skipped: no approved commitment covering the period`)
    if (noMap) parts.push(`${noMap} skipped: no approved chemist mapping`)
    if (left) parts.push(`${left} not reached in time, run again to finish them`)
    let msg = parts.join(', ') + '.'
    if (failed.length) msg += ` ${failed.length} could not be calculated, ${failed.slice(0, 4).join('; ')}${failed.length > 4 ? '; …' : ''}`
    back(path, made || !failed.length ? 'ok' : 'error', msg)
  }
  {
    const { data: dc } = await sb.from('doctors').select('settlement_cycle').eq('id', doctorId.data).eq('org_id', org.id).maybeSingle()
    if (dc?.settlement_cycle === 'monthly' && quarter) back(path, 'error', 'This doctor is settled monthly. Use the Month box.')
    if (dc?.settlement_cycle === 'quarterly' && !quarter) back(path, 'error', 'This doctor is settled quarterly. Choose a quarter.')
  }
  const { data: dup } = await sb.from('settlements').select('id,status').eq('org_id', org.id).eq('doctor_id', doctorId.data).eq('period_start', start).eq('period_end', end).neq('status', 'void').maybeSingle()
  if (dup) redirect(`${one(slug, dup.id)}?error=${encodeURIComponent('A settlement for this doctor and period already exists. Opened it for you.')}`)
  let id: string
  try {
    const built = await buildSettlement({ sb, org } as never, { doctorId: doctorId.data, start, end })
    id = await saveSettlement({ sb, org } as never, { doctorId: doctorId.data, start, end }, built)
  } catch (e) { back(path, 'error', friendly((e as Error).message)) }
  redirect(`${one(slug, id)}?ok=${encodeURIComponent('Draft settlement calculated. Review the figures, then submit for verification.')}`)
}

export async function recalculate(slug: string, fd: FormData) {
  flushSoon()
  const { sb, org } = await loadOrg(slug, list(slug))
  const id = Id.safeParse(fd.get('id'))
  if (!id.success) back(list(slug), 'error', 'Invalid input.')
  const path = one(slug, id.data)
  try { await assertPerm(sb, org.id, 'settlements.calculate') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: s } = await sb.from('settlements').select('doctor_id,period_start,period_end,status').eq('id', id.data).eq('org_id', org.id).maybeSingle()
  if (!s) back(list(slug), 'error', 'Settlement not found.')
  if (s.status !== 'draft') back(path, 'error', 'Only a draft can be recalculated.')
  try {
    const o = { doctorId: s.doctor_id, start: s.period_start, end: s.period_end, settlementId: id.data }
    await saveSettlement({ sb, org } as never, o, await buildSettlement({ sb, org } as never, o))
  } catch (e) { back(path, 'error', friendly((e as Error).message)) }
  back(path, 'ok', 'Recalculated with the latest approved data.')
}

/** A verified settlement whose approval step is not ticked in Approval workflow goes straight to approved. If the person lacks the approve right, or a gate refuses, it simply stays verified for someone else. */
async function autoApprove(sb: Awaited<ReturnType<typeof loadOrg>>['sb'], orgId: string, id: string) {
  const { data: s } = await sb.from('settlements').select('status').eq('id', id).eq('org_id', orgId).maybeSingle()
  if (s?.status !== 'verified') return false
  if (await needsApproval(sb, orgId, 'settlement', id)) return false
  const { error, count } = await sb.from('settlements').update({ status: 'approved' }, { count: 'exact' }).eq('id', id).eq('org_id', orgId).eq('status', 'verified')
  return !error && !!count
}

export async function submitSettlement(slug: string, fd: FormData) {
  flushSoon()
  const { sb, org } = await loadOrg(slug, list(slug))
  const id = Id.safeParse(fd.get('id'))
  if (!id.success) back(list(slug), 'error', 'Invalid input.')
  const path = fd.get('from') === 'list' ? list(slug) : one(slug, id.data) // the list screen's button stays on the list
  const { data: s } = await sb.from('settlements').select('payable,status,doctor_id').eq('id', id.data).eq('org_id', org.id).maybeSingle()
  if (!s || s.status !== 'draft') back(path, 'error', 'Only a draft can be submitted.')
  if (Number(s.payable) < 0) back(path, 'error', 'The payable amount is negative. Review the adjustments first.')
  const { data: d } = await sb.from('doctors').select('mr_user_id,asm_user_id').eq('id', s.doctor_id).maybeSingle()
  const wf = await loadSettings(sb, org.id)
  const needMr = wf.mr.enabled, needAsm = wf.asm.enabled
  if ((needMr && !d?.mr_user_id) || (needAsm && !d?.asm_user_id)) back(path, 'error', `This doctor needs ${needMr && needAsm ? 'both an MR and an ASM' : needMr ? 'an MR' : 'an ASM'} assigned (Doctors screen) so the business can be verified.`)
  const { error, count } = await sb.from('settlements').update({ status: 'pending_verification' }, { count: 'exact' }).eq('id', id.data).eq('org_id', org.id).eq('status', 'draft')
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', 'Not permitted or no longer a draft.')
  const { data: after } = await sb.from('settlements').select('status').eq('id', id.data).eq('org_id', org.id).maybeSingle()
  if (after?.status === 'verified') {
    if (await autoApprove(sb, org.id, id.data)) back(path, 'ok', 'Submitted. No verification or approval is required, so it is approved. A third person must now authorise the payment.')
    back(path, 'ok', 'Submitted. No verification is required, so it is verified and ready for approval.')
  }
  back(path, 'ok', (wf.mr.enabled ? 'Submitted. The doctor’s MR and ASM have been asked to confirm the business.' : 'Submitted. The doctor’s ASM has been asked to confirm the business.'))
}

export async function returnToDraft(slug: string, fd: FormData) {
  const { sb, org } = await loadOrg(slug, list(slug))
  const id = Id.safeParse(fd.get('id'))
  if (!id.success) back(list(slug), 'error', 'Invalid input.')
  const path = one(slug, id.data)
  const { error, count } = await sb.from('settlements').update({ status: 'draft' }, { count: 'exact' }).eq('id', id.data).eq('org_id', org.id).eq('status', 'pending_verification')
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', 'Not permitted or not awaiting verification.')
  back(after(slug, fd, path), 'ok', 'Returned to draft. Earlier confirmations no longer count, so both parties must confirm again after you resubmit.')
}

export async function voidSettlement(slug: string, fd: FormData) {
  const { sb, org } = await loadOrg(slug, list(slug))
  const id = Id.safeParse(fd.get('id'))
  if (!id.success) back(list(slug), 'error', 'Invalid input.')
  const path = one(slug, id.data)
  const { data: s } = await sb.from('settlements').select('status').eq('id', id.data).eq('org_id', org.id).maybeSingle()
  if (!s || !['draft', 'pending_verification'].includes(s.status)) back(path, 'error', 'Only a draft or a settlement awaiting verification can be voided.')
  // Release the statement lines and advances so they can be used in another settlement.
  await sb.from('advance_applications').delete().eq('settlement_id', id.data).eq('org_id', org.id)
  await sb.from('settlement_lines').delete().eq('settlement_id', id.data).eq('org_id', org.id)
  const { error, count } = await sb.from('settlements').update({ status: 'void' }, { count: 'exact' }).eq('id', id.data).eq('org_id', org.id)
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', 'Not permitted.')
  back(list(slug), 'ok', 'Settlement voided. Its statement lines and advances are free to use again.')
}

const Verify = z.object({ id: Id, step: z.enum(['asm', 'mr']), decision: z.enum(['approved', 'rejected', 'discrepancy']), comment: z.string().max(500).optional() })
export async function verifySettlement(slug: string, fd: FormData) {
  flushSoon()
  const { sb, org, user } = await loadOrg(slug, list(slug))
  const p = Verify.safeParse(fields(fd))
  if (!p.success) back(list(slug), 'error', 'Invalid input.')
  const path = one(slug, p.data.id)
  if (p.data.decision !== 'approved' && (p.data.comment ?? '').length < 3) back(path, 'error', 'Please say what is wrong. A comment is required when you do not confirm.')
  try { await assertPerm(sb, org.id, p.data.step === 'asm' ? 'settlements.verify_asm' : 'settlements.verify_mr') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: s } = await sb.from('settlements').select('doctor_id,status').eq('id', p.data.id).eq('org_id', org.id).maybeSingle()
  if (!s || s.status !== 'pending_verification') back(path, 'error', 'This settlement is not awaiting verification.')
  const { data: d } = await sb.from('doctors').select('mr_user_id,asm_user_id').eq('id', s.doctor_id).maybeSingle()
  const assigned = p.data.step === 'asm' ? d?.asm_user_id : d?.mr_user_id
  if (assigned !== user.id) back(path, 'error', `Only the doctor’s assigned ${p.data.step.toUpperCase()} can confirm this step.`)
  const { error } = await sb.from('settlement_approvals').insert({ org_id: org.id, settlement_id: p.data.id, step: p.data.step, decision: p.data.decision, user_id: user.id, comment: p.data.comment ?? null })
  if (error) back(path, 'error', friendly(error.message))
  if (p.data.decision === 'approved' && await autoApprove(sb, org.id, p.data.id)) back(after(slug, fd, path), 'ok', 'Your confirmation is recorded. No further approval is required, so the settlement is approved.')
  back(after(slug, fd, path), 'ok', p.data.decision === 'approved' ? 'Your confirmation is recorded.' : 'Recorded. The settlement has been returned to draft with your comment.')
}

export async function approveSettlement(slug: string, fd: FormData) {
  flushSoon()
  const { sb, org } = await loadOrg(slug, list(slug))
  const id = Id.safeParse(fd.get('id'))
  if (!id.success) back(list(slug), 'error', 'Invalid input.')
  const path = one(slug, id.data)
  try { await assertPerm(sb, org.id, 'settlements.approve') } catch (e) { back(path, 'error', (e as Error).message) }
  try {
    const r = await approveStep(sb, org.id, 'settlement', id.data)
    if (!r.done) back(after(slug, fd, path), 'ok', waitingMessage(r))
  } catch (e) { back(path, 'error', (e as Error).message) }
  const { error, count } = await sb.from('settlements').update({ status: 'approved' }, { count: 'exact' }).eq('id', id.data).eq('org_id', org.id).eq('status', 'verified')
  if (error) back(path, 'error', friendly(error.message, { 'Maker-checker': 'You created this settlement, so someone else must approve it.'}))
  if (!count) back(path, 'error', 'Not permitted or not in the verified state.')
  back(after(slug, fd, path), 'ok', 'Approved. A third person with payment-authorisation rights must now authorise the payment.')
}

export async function holdSettlement(slug: string, fd: FormData) {
  const { sb, org } = await loadOrg(slug, list(slug))
  const p = z.object({ id: Id, reason: z.string().min(5).max(400) }).safeParse(fields(fd))
  if (!p.success) back(list(slug), 'error', 'Give a reason of at least a few words for the hold.')
  const path = one(slug, p.data.id)
  const { error, count } = await sb.from('settlements').update({ status: 'on_hold', hold_reason: p.data.reason }, { count: 'exact' }).eq('id', p.data.id).eq('org_id', org.id).in('status', ['verified', 'approved'])
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', 'Not permitted or cannot be held in this state.')
  back(after(slug, fd, path), 'ok', 'Settlement placed on hold.')
}

export async function releaseSettlement(slug: string, fd: FormData) {
  const { sb, org } = await loadOrg(slug, list(slug))
  const id = Id.safeParse(fd.get('id'))
  if (!id.success) back(list(slug), 'error', 'Invalid input.')
  const path = one(slug, id.data)
  const { error, count } = await sb.from('settlements').update({ status: 'verified', hold_reason: null }, { count: 'exact' }).eq('id', id.data).eq('org_id', org.id).eq('status', 'on_hold')
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', 'Not permitted or not on hold.')
  back(after(slug, fd, path), 'ok', 'Released. It returns to “verified” and needs approval again.')
}

export async function authorisePayment(slug: string, fd: FormData) {
  const { sb, org, user } = await loadOrg(slug, list(slug))
  const id = Id.safeParse(fd.get('id'))
  if (!id.success) back(list(slug), 'error', 'Invalid input.')
  const path = one(slug, id.data)
  try { await assertPerm(sb, org.id, 'settlements.authorise_payment') } catch (e) { back(path, 'error', (e as Error).message) }
  const { error, count } = await sb.from('settlements').update({ authorised_by: user.id }, { count: 'exact' }).eq('id', id.data).eq('org_id', org.id).eq('status', 'approved').is('authorised_by', null)
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', 'Not permitted, not approved, or already authorised.')
  back(after(slug, fd, path), 'ok', 'Payment authorised. Finance can now pay and record the payment reference.')
}

const Pay = z.object({ id: Id, payment_reference: z.string().min(3).max(80), payment_mode: z.enum(['Bank transfer', 'Cheque', 'Cash', 'UPI / online', 'Other']), paid_on: Date_ })
export async function recordPayment(slug: string, fd: FormData) {
  const { sb, org } = await loadOrg(slug, list(slug))
  const p = Pay.safeParse(fields(fd))
  if (!p.success) back(list(slug), 'error', 'Enter the payment reference, mode and date.')
  const path = one(slug, p.data.id)
  try { await assertPerm(sb, org.id, 'settlements.record_payment') } catch (e) { back(path, 'error', (e as Error).message) }
  let ack: string | null = null
  const file = fd.get('ack')
  if (file instanceof File && file.size > 0) {
    try { ack = await storeEvidence(org.id, `ack/${p.data.id}`, file) } catch (e) { back(path, 'error', (e as Error).message) }
  }
  const { error, count } = await sb.from('settlements').update({
    status: 'paid', payment_reference: p.data.payment_reference, payment_mode: p.data.payment_mode, paid_on: p.data.paid_on, acknowledgement_path: ack,
  }, { count: 'exact' }).eq('id', p.data.id).eq('org_id', org.id).eq('status', 'approved')
  if (error) back(path, 'error', friendly(error.message, { 'not been authorised': 'Payment must be authorised by a third person first.' }))
  if (!count) back(path, 'error', 'Not permitted or not in the approved state.')
  back(path, 'ok', 'Payment recorded. The settlement is now final.')
}

// ---- manual adjustments (draft only) ----
/** Re-figures other deductions and payable from the approved adjustments. The caller has already been through the permission checks. */
async function refigurePayable(orgId: string, settlementId: string) {
  const admin = supabaseAdmin()
  const { data: adj } = await admin.from('manual_adjustments').select('amount').eq('org_id', orgId).eq('settlement_id', settlementId).eq('status', 'approved')
  const other = Math.round((adj ?? []).reduce((a, x) => a + Number(x.amount), 0) * 100) / 100
  const { data: cur } = await admin.from('settlements').select('entitlement,advances_applied').eq('id', settlementId).eq('org_id', orgId).single()
  const payable = Math.round((Number(cur!.entitlement) - Number(cur!.advances_applied) - other) * 100) / 100
  return admin.from('settlements').update({ other_deductions: other, payable }).eq('id', settlementId).eq('org_id', orgId).eq('status', 'draft')
}

const Adj = z.object({ id: Id, amount: z.coerce.number().refine(n => n !== 0 && Math.abs(n) < 1e9), reason: z.string().min(5).max(400) })
export async function proposeAdjustment(slug: string, fd: FormData) {
  flushSoon()
  const { sb, org } = await loadOrg(slug, list(slug))
  const p = Adj.safeParse(fields(fd))
  if (!p.success) back(list(slug), 'error', 'Enter an amount (not zero) and a reason of at least 5 characters.')
  const path = one(slug, p.data.id)
  const file = fd.get('evidence')
  if (!(file instanceof File) || file.size === 0) back(path, 'error', 'Attach the supporting evidence (a document or image).')
  try { await assertPerm(sb, org.id, 'settlements.calculate') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: s } = await sb.from('settlements').select('status').eq('id', p.data.id).eq('org_id', org.id).maybeSingle()
  if (!s || s.status !== 'draft') back(path, 'error', 'Adjustments can only be proposed while the settlement is a draft.')
  let evidence: string
  try { evidence = await storeEvidence(org.id, `adj/${p.data.id}`, file) } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: made, error } = await sb.from('manual_adjustments').insert({ org_id: org.id, settlement_id: p.data.id, amount: p.data.amount, reason: p.data.reason, evidence_path: evidence }).select('id').single()
  if (error) back(path, 'error', friendly(error.message))
  // Not ticked (or under its threshold) in Approval workflow: the adjustment counts at once.
  if (!(await needsApproval(sb, org.id, 'adjustment', made.id))) {
    const ok = await sb.from('manual_adjustments').update({ status: 'approved' }).eq('id', made.id).eq('org_id', org.id).eq('status', 'pending')
    if (!ok.error) {
      const r = await refigurePayable(org.id, p.data.id)
      if (r.error) back(path, 'error', friendly(r.error.message))
      back(path, 'ok', 'Adjustment saved. Approval is not required for it, so it is included in the payable amount.')
    }
  }
  back(path, 'ok', 'Adjustment proposed. A different person with approval rights must approve it before it counts.')
}

export async function decideAdjustment(slug: string, fd: FormData) {
  const { sb, org } = await loadOrg(slug, list(slug))
  const p = z.object({ id: Id, settlement_id: Id, decision: z.enum(['approved', 'rejected']) }).safeParse(fields(fd))
  if (!p.success) back(list(slug), 'error', 'Invalid input.')
  const path = one(slug, p.data.settlement_id)
  try { await assertPerm(sb, org.id, 'settlements.approve') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: s } = await sb.from('settlements').select('status').eq('id', p.data.settlement_id).eq('org_id', org.id).maybeSingle()
  if (!s || s.status !== 'draft') back(path, 'error', 'Adjustments can only be decided while the settlement is a draft.')
  if (p.data.decision === 'approved') {
    try {
      const r = await approveStep(sb, org.id, 'adjustment', p.data.id)
      if (!r.done) back(path, 'ok', waitingMessage(r))
    } catch (e) { back(path, 'error', (e as Error).message) }
  }
  const patch: Record<string, string> = { status: p.data.decision }
  const { error, count } = await sb.from('manual_adjustments').update(patch, { count: 'exact' }).eq('id', p.data.id).eq('org_id', org.id).eq('settlement_id', p.data.settlement_id).eq('status', 'pending')
  if (error) back(path, 'error', friendly(error.message, { 'check constraint': 'You proposed this adjustment, so someone else must approve it.' }))
  if (!count) back(path, 'error', 'Not permitted, already decided, or not found.')
  if (p.data.decision === 'approved') {
    // The approver may not hold the calculate permission, so re-figure with the service role after the permission check above.
    const { error: e2 } = await refigurePayable(org.id, p.data.settlement_id)
    if (e2) back(path, 'error', friendly(e2.message))
  }
  back(path, 'ok', p.data.decision === 'approved' ? 'Adjustment approved and included in the payable amount.' : 'Adjustment rejected.')
}

export async function openEvidence(slug: string, fd: FormData) {
  const { sb, org } = await loadOrg(slug, list(slug))
  const p = z.object({ settlement_id: Id, kind: z.enum(['adj', 'ack']), id: z.string().optional() }).safeParse(fields(fd))
  if (!p.success) back(list(slug), 'error', 'Invalid input.')
  const path = one(slug, p.data.settlement_id)
  const { data: s } = await sb.from('settlements').select('id,acknowledgement_path').eq('id', p.data.settlement_id).eq('org_id', org.id).maybeSingle()
  if (!s) back(list(slug), 'error', 'Not found.')
  let target: string | null = null
  if (p.data.kind === 'ack') target = s.acknowledgement_path
  else {
    const { data: a } = await sb.from('manual_adjustments').select('evidence_path').eq('id', p.data.id ?? '').eq('settlement_id', s.id).maybeSingle()
    target = a?.evidence_path ?? null
  }
  if (!target) back(path, 'error', 'No file attached.')
  const { data, error } = await supabaseAdmin().storage.from('statements').createSignedUrl(target, 60, { download: true })
  if (error || !data) back(path, 'error', 'Could not open the file.')
  await sb.rpc('log_event', { p_org: org.id, p_action: 'download', p_entity: 'settlements', p_entity_id: s.id, p_details: { kind: p.data.kind } })
  redirect(data.signedUrl)
}

/** Asks the Payout Review agent to prepare a review pack. It saves a pack only: no settlement is created, approved or paid. */
export async function askPayoutReview(slug: string, fd: FormData) {
  const path = `/o/${slug}/settlements`
  const { sb, org, user } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'settlements.calculate') } catch (e) { back(path, 'error', (e as Error).message) }
  const raw = fields(fd)
  const r = parseQuarter(raw.quarter) ?? (raw.month ? monthRange(raw.month) : null)
  if (!/^[0-9a-f-]{36}$/i.test(raw.doctor_id ?? '') || !r) back(path, 'error', 'Choose one doctor and a period.')
  const { bootAgents } = await import('@/lib/agents/boot')
  const { supabaseStore } = await import('@/lib/agents/store')
  const { runCase } = await import('@/lib/agents/runner')
  const { aiDecide } = await import('@/lib/agents/decide')
  const { subjectId } = await import('@/lib/agents/payout/pure')
  bootAgents()
  const admin = supabaseAdmin()
  const subject = subjectId({ doctorId: raw.doctor_id, start: r!.start, end: r!.end })
  const { data: opened, error } = await admin.rpc('agent_open_case', { p_org: org.id, p_agent: 'payout_review', p_subject_type: 'doctor_period', p_subject_id: subject, p_goal: 'Prepare a review pack for this doctor and period. Do not create, approve or pay a settlement.', p_key: `po:${subject}:${Date.now()}`, p_user: user.id })
  if (error) back(path, 'error', friendly(error.message))
  if (!opened) back(path, 'error', 'The Payout Review agent is switched off. An administrator can switch it on under AI agents.')
  try { await runCase({ store: supabaseStore(admin), db: admin, decideFor: c => aiDecide(c.org_id, c.opened_by), link: () => `/o/${slug}/agents` }, (opened as { id: string }).id) } catch { /* the case keeps its state */ }
  back(path, 'ok', 'The agent prepared a review pack. It is listed below the calculator. No settlement was created.')
}
