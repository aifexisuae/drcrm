'use server'
import { z } from 'zod'
import { expectedVersion, whyNoRows } from '@/lib/master-version'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const Create = z.object({ name: z.string().trim().min(2).max(120), code: z.string().trim().max(30).optional(), joined_on: day.optional() })

/** Next MR code: one past the highest MR- number. */
async function nextCode(sb: Awaited<ReturnType<typeof loadOrg>>['sb'], orgId: string): Promise<string> {
  const { data } = await sb.from('mrs').select('code').eq('org_id', orgId).ilike('code', 'MR-%').order('code', { ascending: false }).limit(1)
  const n = Number(String(data?.[0]?.code ?? '').replace(/\D/g, '')) || 0
  return `MR-${String(n + 1).padStart(4, '0')}`
}

export async function createMr(slug: string, fd: FormData) {
  const path = `/o/${slug}/mrs`
  const { sb, org } = await loadOrg(slug, path)
  const p = Create.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Enter the MR’s name (at least 2 characters).')
  try { await assertPerm(sb, org.id, 'mrs.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const code = p.data.code || await nextCode(sb, org.id)
  const { error } = await sb.from('mrs').insert({ org_id: org.id, code, name: p.data.name, joined_on: p.data.joined_on ?? null })
  if (error) back(path, 'error', friendly(error.message, { mrs_org_code: `The code ${code} is already used by another MR.` }))
  back(path, 'ok', `MR ${p.data.name} added (${code}).`)
}

const Update = z.object({ id: z.string().uuid(), name: z.string().trim().min(2).max(120), joined_on: day.optional(), left_on: day.optional(), active: z.enum(['true', 'false']) })

export async function updateMr(slug: string, fd: FormData) {
  const p0 = fields(fd)
  const path = `/o/${slug}/mrs/${String(p0.id ?? '')}`
  const { sb, org } = await loadOrg(slug, path)
  const p = Update.safeParse(p0)
  if (!p.success) back(path, 'error', 'Check the name and dates.')
  try { await assertPerm(sb, org.id, 'mrs.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  if (p.data.joined_on && p.data.left_on && p.data.left_on < p.data.joined_on) back(path, 'error', 'The leaving date cannot be before the joining date.')
  const ev = expectedVersion(fd)
  const upd = sb.from('mrs').update({ name: p.data.name, joined_on: p.data.joined_on ?? null, left_on: p.data.left_on ?? null, active: p.data.active === 'true' }, { count: 'exact' }).eq('id', p.data.id).eq('org_id', org.id)
  const { error, count } = await (ev ? upd.eq('version', ev) : upd)
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', await whyNoRows(sb, 'mrs', { id: p.data.id, org_id: org.id }, ev))
  back(path, 'ok', 'MR saved.')
}

const AddT = z.object({ mr_id: z.string().uuid(), territory_id: z.string().uuid(), valid_from: day })

export async function addMrTerritory(slug: string, fd: FormData) {
  const p0 = fields(fd)
  const path = `/o/${slug}/mrs/${String(p0.mr_id ?? '')}`
  const { sb, org } = await loadOrg(slug, path)
  const p = AddT.safeParse(p0)
  if (!p.success) back(path, 'error', 'Choose the Territory and the date it starts.')
  try { await assertPerm(sb, org.id, 'mrs.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: t } = await sb.from('territories').select('id').eq('id', p.data.territory_id).eq('org_id', org.id).eq('active', true).maybeSingle()
  if (!t) back(path, 'error', 'Choose the Territory from the list. If it is not there, add it under Territories first.')
  const { error } = await sb.from('mr_territories').insert({ org_id: org.id, mr_id: p.data.mr_id, territory_id: p.data.territory_id, valid_from: p.data.valid_from })
  if (error) back(path, 'error', friendly(error.message, { mr_territories_org_id_mr_id_territory_id_valid_from_key: 'This MR already has that territory from that date.' }))
  back(path, 'ok', 'Territory added.')
}

const EndT = z.object({ id: z.string().uuid(), mr_id: z.string().uuid(), valid_to: day })

export async function endMrTerritory(slug: string, fd: FormData) {
  const p0 = fields(fd)
  const path = `/o/${slug}/mrs/${String(p0.mr_id ?? '')}`
  const { sb, org } = await loadOrg(slug, path)
  const p = EndT.safeParse(p0)
  if (!p.success) back(path, 'error', 'Enter the date the territory ends.')
  try { await assertPerm(sb, org.id, 'mrs.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const ev = expectedVersion(fd)
  const upd = sb.from('mr_territories').update({ valid_to: p.data.valid_to }, { count: 'exact' }).eq('id', p.data.id).eq('org_id', org.id).eq('mr_id', p.data.mr_id)
  const { error, count } = await (ev ? upd.eq('version', ev) : upd)
  if (error) back(path, 'error', friendly(error.message, { mr_territories_check: 'The end date cannot be before the start date.' }))
  if (!count) back(path, 'error', await whyNoRows(sb, 'mr_territories', { id: p.data.id, org_id: org.id }, ev))
  back(path, 'ok', 'Territory ended.')
}
