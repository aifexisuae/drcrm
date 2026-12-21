'use server'
import { z } from 'zod'
import { expectedVersion, whyNoRows } from '@/lib/master-version'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'

const num = z.preprocess(v => (typeof v === 'string' && v.trim() !== '' ? Number(v.replace(/,/g, '')) : null), z.number().min(0).max(1e12).nullable())
const Set_ = z.object({ mr_id: z.string().uuid(), product_id: z.string().uuid(), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), target_value: num, target_qty: num })
const Del = z.object({ mr_id: z.string().uuid(), id: z.string().uuid() })

/** Sets the target for an MR, a product and a month. A month that already has a target is changed. */
export async function saveMrTarget(slug: string, fd: FormData) {
  const raw = fields(fd)
  const path = `/o/${slug}/mrs/performance/${String(raw.mr_id ?? '')}?tab=target`
  const { sb, org } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'mrs.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const p = Set_.safeParse(raw)
  if (!p.success || (p.data.target_value == null && p.data.target_qty == null)) back(path, 'error', 'Choose the product and month, and give a target value, a target quantity, or both.')
  const d = p.data!
  const month = `${d.month}-01`
  const { data: cur } = await sb.from('mr_targets').select('id,version').eq('org_id', org.id).eq('mr_id', d.mr_id).eq('product_id', d.product_id).eq('month', month).maybeSingle()
  if (cur) {
    const ev = expectedVersion(fd)
    const upd = sb.from('mr_targets').update({ target_value: d.target_value, target_qty: d.target_qty }, { count: 'exact' }).eq('id', cur.id).eq('org_id', org.id)
    const { error, count } = await (ev ? upd.eq('version', ev) : upd)
    if (error) back(path, 'error', friendly(error.message, {}))
    if (!count) back(path, 'error', await whyNoRows(sb, 'mr_targets', { id: cur.id, org_id: org.id }, ev))
    back(path, 'ok', 'Target changed.')
  }
  const { error } = await sb.from('mr_targets').insert({ org_id: org.id, mr_id: d.mr_id, product_id: d.product_id, month, target_value: d.target_value, target_qty: d.target_qty })
  if (error) back(path, 'error', friendly(error.message, {}))
  back(path, 'ok', 'Target saved.')
}

export async function removeMrTarget(slug: string, fd: FormData) {
  const raw = fields(fd)
  const path = `/o/${slug}/mrs/performance/${String(raw.mr_id ?? '')}?tab=target`
  const { sb, org } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'mrs.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const p = Del.safeParse(raw)
  if (!p.success) back(path, 'error', 'Could not find that target.')
  const { error, count } = await sb.from('mr_targets').delete({ count: 'exact' }).eq('id', p.data!.id).eq('org_id', org.id).eq('mr_id', p.data!.mr_id)
  if (error) back(path, 'error', friendly(error.message, {}))
  if (!count) back(path, 'error', 'That target was already removed.')
  back(path, 'ok', 'Target removed.')
}
