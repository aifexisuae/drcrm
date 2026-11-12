'use server'
import { z } from 'zod'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'

const Date_ = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const Propose = z.object({
  doctor_id: z.string().uuid(),
  percentage: z.coerce.number().gt(0).lte(100),
  start_date: Date_,
  end_date: Date_.optional(),
  note: z.string().max(400).optional(),
})

export async function proposeCommitment(slug: string, fd: FormData) {
  const path = `/o/${slug}/commitments`
  const { sb, org } = await loadOrg(slug, path)
  const p = Propose.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Choose a doctor, a percentage between 0 and 100, and a start date.')
  if (p.data.end_date && p.data.end_date < p.data.start_date) back(path, 'error', 'The end date cannot be before the start date.')
  try { await assertPerm(sb, org.id, 'commitments.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: last } = await sb.from('commitments').select('version').eq('org_id', org.id).eq('doctor_id', p.data.doctor_id)
    .order('version', { ascending: false }).limit(1).maybeSingle()
  const version = (last?.version ?? 0) + 1
  const { error } = await sb.from('commitments').insert({
    org_id: org.id, doctor_id: p.data.doctor_id, percentage: p.data.percentage, start_date: p.data.start_date,
    end_date: p.data.end_date ?? null, version, note: p.data.note ?? null,
  })
  if (error) back(path, 'error', friendly(error.message))
  back(path, 'ok', `Version ${version} proposed. A second person with approval rights must approve it.`)
}

export async function approveCommitment(slug: string, fd: FormData) {
  const path = `/o/${slug}/commitments`
  const { sb, org } = await loadOrg(slug, path)
  const id = z.string().uuid().safeParse(fd.get('id'))
  if (!id.success) back(path, 'error', 'Invalid input.')
  try { await assertPerm(sb, org.id, 'commitments.approve') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: cur } = await sb.from('commitments').select('id,doctor_id,start_date,version,status').eq('id', id.data).eq('org_id', org.id).maybeSingle()
  if (!cur || cur.status !== 'pending') back(path, 'error', 'Not found or already decided.')
  const { error } = await sb.from('commitments').update({ status: 'approved' }).eq('id', cur.id).eq('org_id', org.id).eq('status', 'pending')
  if (error) back(path, 'error', friendly(error.message, { 'check constraint': 'You proposed this commitment, so someone else must approve it.' }))
  // The new version replaces earlier approved ones; close their period the day before this one starts.
  const { data: older } = await sb.from('commitments').select('id,start_date,end_date').eq('org_id', org.id).eq('doctor_id', cur.doctor_id).eq('status', 'approved').neq('id', cur.id)
  const dayBefore = new Date(new Date(cur.start_date + 'T00:00:00Z').getTime() - 86400000).toISOString().slice(0, 10)
  for (const o of older ?? []) {
    const patch: Record<string, string> = { status: 'superseded' }
    if (dayBefore >= o.start_date && (!o.end_date || o.end_date > dayBefore)) patch.end_date = dayBefore
    await sb.from('commitments').update(patch).eq('id', o.id).eq('org_id', org.id)
  }
  back(path, 'ok', 'Commitment approved. Earlier versions for this doctor are now superseded.')
}

export async function withdrawCommitment(slug: string, fd: FormData) {
  const path = `/o/${slug}/commitments`
  const { sb, org } = await loadOrg(slug, path)
  const id = z.string().uuid().safeParse(fd.get('id'))
  if (!id.success) back(path, 'error', 'Invalid input.')
  const { error, count } = await sb.from('commitments').update({ status: 'superseded' }, { count: 'exact' }).eq('id', id.data).eq('org_id', org.id).eq('status', 'pending')
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', 'Not permitted, already decided, or not found.')
  back(path, 'ok', 'Proposal withdrawn.')
}
