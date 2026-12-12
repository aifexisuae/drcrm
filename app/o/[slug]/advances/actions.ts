'use server'
import { flushSoon } from '@/lib/notify-outbox'
import { z } from 'zod'
import { approveStep, approveMany, loadSettings, maySelfApprove, waitingMessage, needsApproval } from '@/lib/workflow'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'

const Record_ = z.object({
  doctor_id: z.string().uuid(),
  commitment_id: z.string().uuid().optional(),
  amount: z.coerce.number().gt(0).max(1_000_000_000),
  paid_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  mode: z.enum(['Bank transfer', 'Cheque', 'Cash', 'UPI / online', 'Other']),
  reference: z.string().min(1).max(80),
})

export async function recordAdvance(slug: string, fd: FormData) {
  flushSoon()
  const path = `/o/${slug}/advances`
  const { sb, org } = await loadOrg(slug, path)
  const p = Record_.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Choose a doctor, enter an amount above zero, a date, a mode and the payment reference.')
  try { await assertPerm(sb, org.id, 'advances.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  if (p.data.commitment_id) {
    const { data: c } = await sb.from('commitments').select('id').eq('id', p.data.commitment_id).eq('doctor_id', p.data.doctor_id).eq('org_id', org.id).maybeSingle()
    if (!c) back(path, 'error', 'That commitment does not belong to the chosen doctor.')
  }
  const { data: made, error } = await sb.from('advances').insert({
    org_id: org.id, doctor_id: p.data.doctor_id, commitment_id: p.data.commitment_id ?? null,
    amount: p.data.amount, currency: org.reporting_currency, paid_on: p.data.paid_on, mode: p.data.mode, reference: p.data.reference,
  }).select('id').single()
  if (error) back(path, 'error', friendly(error.message, { 'advances_org_id_reference_key': 'That payment reference was already recorded. Each advance needs its own reference.' }))
  if (made && !(await needsApproval(sb, org.id, 'advance', made.id))) {
    const r = await sb.from('advances').update({ status: 'approved' }).eq('id', made.id).eq('org_id', org.id).eq('status', 'pending')
    if (r.error) back(path, 'error', `Advance recorded but could not be approved: ${friendly(r.error.message)}`)
    back(path, 'ok', 'Advance recorded. Approval is not required for it, so it can be deducted now.')
  }
  back(path, 'ok', 'Advance recorded. A second person with approval rights must approve it before it can be deducted.')
}

export async function approveAdvance(slug: string, fd: FormData) {
  const path = fd.get('from') === 'inbox' ? `/o/${slug}/inbox` : `/o/${slug}/advances`
  const { sb, org } = await loadOrg(slug, path)
  const id = z.string().uuid().safeParse(fd.get('id'))
  if (!id.success) back(path, 'error', 'Invalid input.')
  try { await assertPerm(sb, org.id, 'advances.approve') } catch (e) { back(path, 'error', (e as Error).message) }
  try {
    const r = await approveStep(sb, org.id, 'advance', id.data)
    if (!r.done) back(path, 'ok', waitingMessage(r))
  } catch (e) { back(path, 'error', (e as Error).message) }
  const { error, count } = await sb.from('advances').update({ status: 'approved' }, { count: 'exact' }).eq('id', id.data).eq('org_id', org.id).eq('status', 'pending')
  if (error) back(path, 'error', friendly(error.message, { 'check constraint': 'You recorded this advance, so someone else must approve it.' }))
  if (!count) back(path, 'error', 'Not permitted, already approved, or not found.')
  back(path, 'ok', 'Advance approved.')
}
