'use server'
import { flushSoon } from '@/lib/notify-outbox'
import { expectedVersion, whyNoRows } from '@/lib/master-version'
import { z } from 'zod'
import { approveStep, approveMany, loadSettings, maySelfApprove, waitingMessage, needsApproval } from '@/lib/workflow'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly, normalizeName } from '@/lib/forms'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { mappingKey } from '@/lib/agents/chemist/pure'

const Id = z.string().uuid()

export async function addAlias(slug: string, pharmacyId: string, fd: FormData) {
  const path = `/o/${slug}/pharmacies/${pharmacyId}`
  const { sb, org, user } = await loadOrg(slug, path)
  const p = z.object({ alias: z.string().min(2).max(160), distributor_id: z.string().uuid().optional().or(z.literal('')) }).safeParse(fields(fd))
  if (!p.success || !Id.safeParse(pharmacyId).success) back(path, 'error', 'Enter an alias (at least 2 characters).')
  const normalized = normalizeName(p.data.alias)
  if (normalized.length < 2) back(path, 'error', 'That alias has no usable letters or numbers.')
  try { await assertPerm(sb, org.id, 'pharmacies.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  if (p.data.distributor_id) {
    // A name for ONE distributor: used only on that distributor's statements.
    const admin = supabaseAdmin()
    const { data: d } = await admin.from('distributors').select('id').eq('id', p.data.distributor_id).eq('org_id', org.id).maybeSingle()
    if (!d) back(path, 'error', 'Choose a distributor from this organisation.')
    const key = mappingKey(p.data.alias)
    if (key.length < 2) back(path, 'error', 'That name has no usable letters or numbers.')
    const del = await admin.from('chemist_mappings').delete().eq('org_id', org.id).eq('distributor_id', d.id).eq('raw_norm', key).eq('status', 'approved')
    if (del.error) back(path, 'error', friendly(del.error.message))
    const ins = await admin.from('chemist_mappings').insert({ org_id: org.id, distributor_id: d.id, raw_norm: key, pin: null, pharmacy_id: pharmacyId, status: 'approved', evidence: { printed: p.data.alias, by: 'chemist page' }, decided_by: user.id })
    if (ins.error) back(path, 'error', friendly(ins.error.message))
    back(path, 'ok', 'Name added for that distributor.')
  }
  const { error } = await sb.from('pharmacy_aliases').insert({ org_id: org.id, pharmacy_id: pharmacyId, alias: p.data.alias, normalized })
  if (error) back(path, 'error', friendly(error.message, { 'pharmacy_aliases_org_id_normalized_key': 'That alias is already used by a chemist in this organisation.' }))
  back(path, 'ok', 'Alias added.')
}

export async function removeAlias(slug: string, pharmacyId: string, fd: FormData) {
  const path = `/o/${slug}/pharmacies/${pharmacyId}`
  const { sb, org } = await loadOrg(slug, path)
  const id = Id.safeParse(fd.get('id'))
  if (!id.success) back(path, 'error', 'Invalid input.')
  if (fd.get('scoped') === '1') {
    try { await assertPerm(sb, org.id, 'pharmacies.manage') } catch (e) { back(path, 'error', (e as Error).message) }
    const r = await supabaseAdmin().from('chemist_mappings').delete({ count: 'exact' }).eq('id', id.data).eq('org_id', org.id).eq('pharmacy_id', pharmacyId)
    if (r.error) back(path, 'error', friendly(r.error.message))
    if (!r.count) back(path, 'error', 'That name was not found.')
    back(path, 'ok', 'Name removed for that distributor.')
  }
  const { error, count } = await sb.from('pharmacy_aliases').delete({ count: 'exact' }).eq('id', id.data).eq('org_id', org.id)
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', 'Not permitted or not found. (If removing aliases fails, run migration 0007.)')
  back(path, 'ok', 'Alias removed.')
}

export async function linkDistributor(slug: string, pharmacyId: string, fd: FormData) {
  const path = `/o/${slug}/pharmacies/${pharmacyId}`
  const { sb, org } = await loadOrg(slug, path)
  const d = Id.safeParse(fd.get('distributor_id'))
  if (!d.success) back(path, 'error', 'Choose a distributor.')
  try { await assertPerm(sb, org.id, 'pharmacies.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const code = String(fd.get('distributor_code') ?? '').trim().slice(0, 40) || null
  const { error } = await sb.from('pharmacy_distributors').insert({ org_id: org.id, pharmacy_id: pharmacyId, distributor_id: d.data, distributor_code: code })
  if (error) back(path, 'error', friendly(error.message, { 'pharmacy_distributors_pkey': 'Already linked to that distributor.', 'pharmacy_distributors_code_uq': 'That chemist code is already used by another chemist for this distributor.' }))
  back(path, 'ok', 'Distributor linked.')
}

export async function setChemistCode(slug: string, pharmacyId: string, fd: FormData) {
  const path = `/o/${slug}/pharmacies/${pharmacyId}`
  const { sb, org } = await loadOrg(slug, path)
  const d = Id.safeParse(fd.get('distributor_id'))
  if (!d.success) back(path, 'error', 'Invalid input.')
  try { await assertPerm(sb, org.id, 'pharmacies.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const code = String(fd.get('distributor_code') ?? '').trim().slice(0, 40) || null
  const ev = expectedVersion(fd)
  const upd = sb.from('pharmacy_distributors').update({ distributor_code: code }, { count: 'exact' }).eq('pharmacy_id', pharmacyId).eq('distributor_id', d.data).eq('org_id', org.id)
  const { error, count } = await (ev ? upd.eq('version', ev) : upd)
  if (error) back(path, 'error', friendly(error.message, { 'pharmacy_distributors_code_uq': 'That chemist code is already used by another chemist for this distributor.' }))
  if (!count) back(path, 'error', await whyNoRows(sb, 'pharmacy_distributors', { pharmacy_id: pharmacyId, distributor_id: d.data, org_id: org.id }, ev))
  back(path, 'ok', 'Chemist code saved.')
}

export async function unlinkDistributor(slug: string, pharmacyId: string, fd: FormData) {
  const path = `/o/${slug}/pharmacies/${pharmacyId}`
  const { sb, org } = await loadOrg(slug, path)
  const d = Id.safeParse(fd.get('distributor_id'))
  if (!d.success) back(path, 'error', 'Invalid input.')
  const { error, count } = await sb.from('pharmacy_distributors').delete({ count: 'exact' }).eq('pharmacy_id', pharmacyId).eq('distributor_id', d.data).eq('org_id', org.id)
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', 'Not permitted or not found. (If unlinking fails, run migration 0007.)')
  back(path, 'ok', 'Distributor unlinked.')
}

const Propose = z.object({ doctor_id: Id, valid_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), note: z.string().max(300).optional(), product_id: z.string().uuid().optional() })

export async function proposeMapping(slug: string, pharmacyId: string, fd: FormData) {
  flushSoon()
  const path = `/o/${slug}/pharmacies/${pharmacyId}`
  const { sb, org } = await loadOrg(slug, path)
  const p = Propose.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Choose a doctor and a start date.')
  try { await assertPerm(sb, org.id, 'pharmacies.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  if (!p.data.product_id) {
    const { data: clash } = await sb.from('doctor_pharmacy_map').select('id').eq('org_id', org.id).eq('pharmacy_id', pharmacyId).neq('doctor_id', p.data.doctor_id).is('product_id', null).in('status', ['proposed', 'approved']).or(`valid_to.is.null,valid_to.gte.${p.data.valid_from}`).limit(1)
    if (clash?.length) back(path, 'error', 'This chemist is already linked to another doctor for all products. Choose a product on each mapping to split it, or end the earlier mapping first.')
  }
  const { data: made, error } = await sb.from('doctor_pharmacy_map').insert({
    org_id: org.id, doctor_id: p.data.doctor_id, pharmacy_id: pharmacyId, valid_from: p.data.valid_from, note: p.data.note ?? null, product_id: p.data.product_id ?? null,
  }).select('id').single()
  if (error) back(path, 'error', friendly(error.message))
  if (made && !(await needsApproval(sb, org.id, 'mapping', made.id))) {
    const r = await sb.from('doctor_pharmacy_map').update({ status: 'approved' }).eq('id', made.id).eq('org_id', org.id).eq('status', 'proposed')
    if (r.error) back(path, 'error', `Mapping saved but could not be approved: ${friendly(r.error.message)}`)
    back(path, 'ok', 'Mapping saved. Approval is not required for it, so it counts now.')
  }
  back(path, 'ok', 'Mapping proposed. A second person with approval rights must approve it before it counts.')
}

export async function approveMapping(slug: string, pharmacyId: string, fd: FormData) {
  const path = `/o/${slug}/pharmacies/${pharmacyId}`
  const { sb, org } = await loadOrg(slug, path)
  const id = Id.safeParse(fd.get('id'))
  if (!id.success) back(path, 'error', 'Invalid input.')
  try { await assertPerm(sb, org.id, 'mappings.approve') } catch (e) { back(path, 'error', (e as Error).message) }
  try {
    const r = await approveStep(sb, org.id, 'mapping', id.data)
    if (!r.done) back(path, 'ok', waitingMessage(r))
  } catch (e) { back(path, 'error', (e as Error).message) }
  const { error, count } = await sb.from('doctor_pharmacy_map').update({ status: 'approved' }, { count: 'exact' })
    .eq('id', id.data).eq('org_id', org.id).eq('status', 'proposed')
  if (error) back(path, 'error', friendly(error.message, { 'doctor_pharmacy_map_check': 'You proposed this mapping, so someone else must approve it.', 'check constraint': 'You proposed this mapping, so someone else must approve it.' }))
  if (!count) back(path, 'error', 'Not permitted, already decided, or not found.')
  back(path, 'ok', 'Mapping approved.')
}

export async function revokeMapping(slug: string, pharmacyId: string, fd: FormData) {
  const path = `/o/${slug}/pharmacies/${pharmacyId}`
  const { sb, org } = await loadOrg(slug, path)
  const id = Id.safeParse(fd.get('id'))
  if (!id.success) back(path, 'error', 'Invalid input.')
  const today = new Date().toISOString().slice(0, 10)
  const { error, count } = await sb.from('doctor_pharmacy_map').update({ status: 'revoked', valid_to: today }, { count: 'exact' })
    .eq('id', id.data).eq('org_id', org.id).in('status', ['proposed', 'approved'])
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', 'Not permitted or not found.')
  back(path, 'ok', 'Mapping revoked.')
}
