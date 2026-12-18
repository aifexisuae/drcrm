'use server'
import { z } from 'zod'
import { expectedVersion, whyNoRows } from '@/lib/master-version'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'

const Create = z.object({
  code: z.string().max(30).optional(), name: z.string().min(2).max(160), pack: z.string().max(40).optional(),
  aliases: z.string().max(400).optional(),
  nrv: z.coerce.number().min(0), ptr: z.coerce.number().min(0), valid_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
})

export async function createProduct(slug: string, fd: FormData) {
  const path = `/o/${slug}/products`
  const { sb, org } = await loadOrg(slug, path)
  const p = Create.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Enter the product name, NRV and PTR.')
  try { await assertPerm(sb, org.id, 'products.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  let code = p.data.code
  if (!code) {
    const { data } = await sb.from('products').select('code').eq('org_id', org.id).like('code', 'PR-%')
    const max = Math.max(0, ...(data ?? []).map(r => Number(String(r.code).slice(3)) || 0))
    code = 'PR-' + String(max + 1).padStart(4, '0')
  }
  const { data: made, error } = await sb.from('products').insert({
    org_id: org.id, code, name: p.data.name, pack: p.data.pack ?? null,
    aliases: (p.data.aliases ?? '').split(/[;|]/).map(s => s.trim()).filter(Boolean),
  }).select('id').single()
  if (error) back(path, 'error', friendly(error.message, { 'products_org_id_code_key': `Code ${code} is already used. Enter a different code.` }))
  const pr = await sb.from('product_prices').insert({ org_id: org.id, product_id: made.id, valid_from: p.data.valid_from ?? '2000-01-01', nrv: p.data.nrv, ptr: p.data.ptr })
  if (pr.error) back(path, 'error', `Product ${code} was added but its price was not saved: ${friendly(pr.error.message)}`)
  back(path, 'ok', `Product ${p.data.name} added (${code}).`)
}

// Come back to the product's own page when the change was made there.
function returnPath(slug: string, fd: FormData, fallback: string) {
  const id = String(fd.get('product_id') ?? fd.get('id') ?? '')
  return fd.get('from') === 'detail' && /^[0-9a-f-]{36}$/.test(id) ? `${fallback}/${id}` : fallback
}

const Price = z.object({ product_id: z.string().uuid(), valid_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), nrv: z.coerce.number().min(0), ptr: z.coerce.number().min(0) })

export async function addPrice(slug: string, fd: FormData) {
  const path = returnPath(slug, fd, `/o/${slug}/products`)
  const { sb, org } = await loadOrg(slug, path)
  const p = Price.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Enter the date, NRV and PTR.')
  try { await assertPerm(sb, org.id, 'products.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const { error } = await sb.from('product_prices').insert({ org_id: org.id, ...p.data })
  if (error) back(path, 'error', friendly(error.message, { 'product_prices_org_id_product_id_valid_from_key': 'A price for this product and date already exists. Pick a different date.' }))
  back(path, 'ok', 'New price saved. Earlier prices are kept for past periods.')
}

export async function setProductActive(slug: string, fd: FormData) {
  const path = returnPath(slug, fd, `/o/${slug}/products`)
  const { sb, org } = await loadOrg(slug, path)
  const id = String(fd.get('id') ?? ''), active = fd.get('active') === 'true'
  if (!/^[0-9a-f-]{36}$/.test(id)) back(path, 'error', 'Unknown product.')
  try { await assertPerm(sb, org.id, 'products.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const ev = expectedVersion(fd)
  const upd = sb.from('products').update({ active }, { count: 'exact' }).eq('id', id).eq('org_id', org.id)
  const { error, count } = await (ev ? upd.eq('version', ev) : upd)
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', await whyNoRows(sb, 'products', { id, org_id: org.id }, ev))
  back(path, 'ok', active ? 'Product activated.' : 'Product deactivated. It stays on past statements.')
}
