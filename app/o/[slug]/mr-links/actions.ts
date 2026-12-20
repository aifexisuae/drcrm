'use server'
import { z } from 'zod'
import { expectedVersion, whyNoRows } from '@/lib/master-version'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const Add = z.object({ kind: z.enum(['product', 'doctor']), owner_id: z.string().uuid(), mr_id: z.string().uuid(), valid_from: day })
const End = z.object({ kind: z.enum(['product', 'doctor']), owner_id: z.string().uuid(), id: z.string().uuid(), valid_to: day })
const cfg = {
  product: { table: 'product_mrs', col: 'product_id', perm: 'products.manage', page: 'products' },
  doctor: { table: 'doctor_mrs', col: 'doctor_id', perm: 'doctors.manage', page: 'doctors' },
} as const
const where = (slug: string, k: 'product' | 'doctor', id: string) => `/o/${slug}/${cfg[k].page}/${id}`

/** Links an MR to a product, or to a doctor, from a date. The database refuses a second MR for the same doctor and product in the same period. */
export async function addMrLink(slug: string, fd: FormData) {
  const raw = fields(fd)
  const p = Add.safeParse(raw)
  const k = raw.kind === 'doctor' ? 'doctor' : 'product'
  const path = where(slug, k, String(raw.owner_id ?? ''))
  const { sb, org } = await loadOrg(slug, path)
  if (!p.success) back(path, 'error', 'Choose the MR and the date it starts.')
  const c = cfg[p.data.kind]
  try { await assertPerm(sb, org.id, c.perm) } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: mr } = await sb.from('mrs').select('id').eq('id', p.data.mr_id).eq('org_id', org.id).eq('active', true).maybeSingle()
  if (!mr) back(path, 'error', 'Choose an active MR from the list.')
  const { error } = await sb.from(c.table).insert({ org_id: org.id, [c.col]: p.data.owner_id, mr_id: p.data.mr_id, valid_from: p.data.valid_from })
  if (error) back(path, 'error', friendly(error.message, { [`${c.table}_org_id_`]: 'That MR is already linked from that date.' }))
  back(path, 'ok', 'MR linked.')
}

export async function endMrLink(slug: string, fd: FormData) {
  const raw = fields(fd)
  const p = End.safeParse(raw)
  const k = raw.kind === 'doctor' ? 'doctor' : 'product'
  const path = where(slug, k, String(raw.owner_id ?? ''))
  const { sb, org } = await loadOrg(slug, path)
  if (!p.success) back(path, 'error', 'Enter the date the link ends.')
  const c = cfg[p.data.kind]
  try { await assertPerm(sb, org.id, c.perm) } catch (e) { back(path, 'error', (e as Error).message) }
  const ev = expectedVersion(fd)
  const upd = sb.from(c.table).update({ valid_to: p.data.valid_to }, { count: 'exact' }).eq('id', p.data.id).eq('org_id', org.id).eq(c.col, p.data.owner_id)
  const { error, count } = await (ev ? upd.eq('version', ev) : upd)
  if (error) back(path, 'error', friendly(error.message, { check: 'The end date cannot be before the start date.' }))
  if (!count) back(path, 'error', await whyNoRows(sb, c.table, { id: p.data.id, org_id: org.id }, ev))
  back(path, 'ok', 'Link ended.')
}
