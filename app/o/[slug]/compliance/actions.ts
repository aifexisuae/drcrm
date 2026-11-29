'use server'
import { z } from 'zod'
import { approveStep, approveMany, loadSettings, maySelfApprove, waitingMessage, needsApproval } from '@/lib/workflow'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'

const Create = z.object({
  country: z.string().regex(/^[A-Za-z]{2}$/),
  reference: z.string().min(3).max(200),
  max_percentage: z.coerce.number().gt(0).lte(100).optional(),
  note: z.string().max(400).optional(),
})

export async function createPack(slug: string, fd: FormData) {
  const path = `/o/${slug}/compliance`
  const { sb, org } = await loadOrg(slug, path)
  const p = Create.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Enter a two-letter country code and the legal / policy reference the pack is based on.')
  try { await assertPerm(sb, org.id, 'compliance.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const country = p.data.country.toUpperCase()
  const { data: last } = await sb.from('country_rule_packs').select('version').eq('org_id', org.id).eq('country', country).order('version', { ascending: false }).limit(1).maybeSingle()
  const version = (last?.version ?? 0) + 1
  const config: Record<string, unknown> = { reference: p.data.reference }
  if (p.data.max_percentage) config.max_percentage = p.data.max_percentage
  const { data: made, error } = await sb.from('country_rule_packs').insert({ org_id: org.id, country, version, config, note: p.data.note ?? null }).select('id').single()
  if (error) back(path, 'error', friendly(error.message))
  if (made && !(await needsApproval(sb, org.id, 'pack', made.id))) {
    // Approval is not required: retire the country's current pack and approve this one now.
    const { data: old } = await sb.from('country_rule_packs').select('id').eq('org_id', org.id).eq('country', country).eq('status', 'approved')
    for (const o of old ?? []) await sb.from('country_rule_packs').update({ status: 'retired' }).eq('id', o.id).eq('org_id', org.id)
    const r = await sb.from('country_rule_packs').update({ status: 'approved' }).eq('id', made.id).eq('org_id', org.id).eq('status', 'draft')
    if (r.error) {
      for (const o of old ?? []) await sb.from('country_rule_packs').update({ status: 'approved' }).eq('id', o.id).eq('org_id', org.id)
      back(path, 'error', `Rule pack ${country} v${version} saved as a draft but could not be approved: ${friendly(r.error.message)}`)
    }
    back(path, 'ok', `Rule pack ${country} v${version} saved and approved. Approval is not required for it.`)
  }
  back(path, 'ok', `Rule pack ${country} v${version} saved as a draft. Someone with compliance approval rights must approve it.`)
}

export async function approvePack(slug: string, fd: FormData) {
  const path = `/o/${slug}/compliance`
  const { sb, org } = await loadOrg(slug, path)
  const id = z.string().uuid().safeParse(fd.get('id'))
  if (!id.success) back(path, 'error', 'Invalid input.')
  try { await assertPerm(sb, org.id, 'compliance.approve') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: cur } = await sb.from('country_rule_packs').select('id,country,status,created_by').eq('id', id.data).eq('org_id', org.id).maybeSingle()
  if (!cur || cur.status !== 'draft') back(path, 'error', 'Not found or already decided.')
  try {
    const r = await approveStep(sb, org.id, 'pack', cur.id)
    if (!r.done) back(path, 'ok', waitingMessage(r))
  } catch (e) { back(path, 'error', (e as Error).message) }
  // Only one approved pack per country: retire the current one, then approve this one.
  const { data: old } = await sb.from('country_rule_packs').select('id').eq('org_id', org.id).eq('country', cur.country).eq('status', 'approved')
  for (const o of old ?? []) {
    const { error } = await sb.from('country_rule_packs').update({ status: 'retired' }).eq('id', o.id).eq('org_id', org.id)
    if (error) back(path, 'error', friendly(error.message))
  }
  const { error } = await sb.from('country_rule_packs').update({ status: 'approved' }).eq('id', cur.id).eq('org_id', org.id).eq('status', 'draft')
  if (error) {
    for (const o of old ?? []) await sb.from('country_rule_packs').update({ status: 'approved' }).eq('id', o.id).eq('org_id', org.id)
    back(path, 'error', friendly(error.message))
  }
  back(path, 'ok', `${cur.country} rule pack approved. Settlements for doctors in ${cur.country} can now be approved.`)
}

export async function retirePack(slug: string, fd: FormData) {
  const path = `/o/${slug}/compliance`
  const { sb, org } = await loadOrg(slug, path)
  const id = z.string().uuid().safeParse(fd.get('id'))
  if (!id.success) back(path, 'error', 'Invalid input.')
  try { await assertPerm(sb, org.id, 'compliance.approve') } catch (e) { back(path, 'error', (e as Error).message) }
  const { error, count } = await sb.from('country_rule_packs').update({ status: 'retired' }, { count: 'exact' }).eq('id', id.data).eq('org_id', org.id).in('status', ['approved', 'draft'])
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', 'Not permitted or not found.')
  back(path, 'ok', 'Rule pack retired. Settlements in that country cannot be approved until a new pack is approved.')
}
