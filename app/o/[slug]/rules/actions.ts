'use server'
import { flushSoon } from '@/lib/notify-outbox'
import { z } from 'zod'
import { approveStep, approveMany, loadSettings, maySelfApprove, waitingMessage, needsApproval } from '@/lib/workflow'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'

const Propose = z.object({
  business_base: z.enum(['gross', 'net', 'collections']),
  taxes_included: z.coerce.boolean().optional(),
  credit_notes_deducted: z.coerce.boolean().optional(),
  match_threshold: z.coerce.number().min(50).max(100),
})

export async function proposeRule(slug: string, fd: FormData) {
  flushSoon()
  const path = `/o/${slug}/rules`
  const { sb, org } = await loadOrg(slug, path)
  const p = Propose.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Choose a business base and a matching threshold between 50 and 100.')
  try { await assertPerm(sb, org.id, 'rules.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: last } = await sb.from('rule_versions').select('version').eq('org_id', org.id).order('version', { ascending: false }).limit(1).maybeSingle()
  const version = (last?.version ?? 0) + 1
  const { data: made, error } = await sb.from('rule_versions').insert({
    org_id: org.id, version, business_base: p.data.business_base,
    taxes_included: fd.get('taxes_included') === 'on', credit_notes_deducted: fd.get('credit_notes_deducted') === 'on',
    match_threshold: p.data.match_threshold,
  }).select('id').single()
  if (error) back(path, 'error', friendly(error.message))
  if (made && !(await needsApproval(sb, org.id, 'rule', made.id))) {
    const r = await sb.from('rule_versions').update({ status: 'active' }).eq('id', made.id).eq('org_id', org.id).eq('status', 'pending')
    if (r.error) back(path, 'error', `Rule version ${version} saved but could not be activated: ${friendly(r.error.message)}`)
    back(path, 'ok', `Rule version ${version} saved and active. Approval is not required for it. It applies to settlements calculated from now on.`)
  }
  back(path, 'ok', `Rule version ${version} proposed. A second person with approval rights must approve it before it applies.`)
}

export async function approveRule(slug: string, fd: FormData) {
  const path = `/o/${slug}/rules`
  const { sb, org } = await loadOrg(slug, path)
  const id = z.string().uuid().safeParse(fd.get('id'))
  if (!id.success) back(path, 'error', 'Invalid input.')
  try { await assertPerm(sb, org.id, 'rules.approve') } catch (e) { back(path, 'error', (e as Error).message) }
  try {
    const r = await approveStep(sb, org.id, 'rule', id.data)
    if (!r.done) back(path, 'ok', waitingMessage(r))
  } catch (e) { back(path, 'error', (e as Error).message) }
  const { error, count } = await sb.from('rule_versions').update({ status: 'active' }, { count: 'exact' }).eq('id', id.data).eq('org_id', org.id).eq('status', 'pending')
  if (error) back(path, 'error', friendly(error.message, { 'check constraint': 'You proposed this version, so someone else must approve it.' }))
  if (!count) back(path, 'error', 'Not permitted, already decided, or not found.')
  back(path, 'ok', 'Rule version approved and now active. It applies to settlements calculated from now on; existing settlements keep the version they used.')
}

export async function rejectRule(slug: string, fd: FormData) {
  const path = `/o/${slug}/rules`
  const { sb, org } = await loadOrg(slug, path)
  const id = z.string().uuid().safeParse(fd.get('id'))
  if (!id.success) back(path, 'error', 'Invalid input.')
  const { error, count } = await sb.from('rule_versions').update({ status: 'rejected' }, { count: 'exact' }).eq('id', id.data).eq('org_id', org.id).eq('status', 'pending')
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', 'Not permitted, already decided, or not found.')
  back(path, 'ok', 'Proposal rejected.')
}
