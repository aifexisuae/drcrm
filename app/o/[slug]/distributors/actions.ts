'use server'
import { z } from 'zod'
import { expectedVersion, whyNoRows } from '@/lib/master-version'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'

const Create = z.object({
  name: z.string().min(2).max(120),
  country: z.string().regex(/^[A-Za-z]{2}$/).optional(),
  tax_id_type: z.string().max(20).optional(),
  tax_id: z.string().max(40).optional(),
  aliases: z.string().max(400).optional(),
})

/** "A; B" or one per line, trimmed, no blanks or repeats. */
const splitAliases = (s?: string | null) => [...new Set((s ?? '').split(/[;\n]/).map(x => x.trim()).filter(x => x.length >= 2))].slice(0, 20)

export async function createDistributor(slug: string, fd: FormData) {
  const path = `/o/${slug}/distributors`
  const { sb, org } = await loadOrg(slug, path)
  const p = Create.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Enter the distributor name and a 2-letter country code.')
  try { await assertPerm(sb, org.id, 'distributors.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const { error } = await sb.from('distributors').insert({
    org_id: org.id, name: p.data.name, country: (p.data.country ?? org.country).toUpperCase(),
    tax_id_type: p.data.tax_id ? (p.data.tax_id_type ?? 'GSTIN') : null, tax_id: p.data.tax_id ?? null, aliases: splitAliases(p.data.aliases),
  })
  if (error) back(path, 'error', friendly(error.message, { 'distributors_org_id_name_key': 'A distributor with that name already exists.' }))
  back(path, 'ok', `Distributor ${p.data.name} added.`)
}

export async function setDistributorActive(slug: string, fd: FormData) {
  const id0 = String(fd.get('id') ?? '')
  const path = fd.get('from') === 'detail' && /^[0-9a-f-]{36}$/.test(id0) ? `/o/${slug}/distributors/${id0}` : `/o/${slug}/distributors`
  const { sb, org } = await loadOrg(slug, path)
  const p = z.object({ id: z.string().uuid(), active: z.enum(['true', 'false']) }).safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Invalid input.')
  const ev = expectedVersion(fd)
  const upd = sb.from('distributors').update({ active: p.data.active === 'true' }, { count: 'exact' }).eq('id', p.data.id).eq('org_id', org.id)
  const { error, count } = await (ev ? upd.eq('version', ev) : upd)
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', await whyNoRows(sb, 'distributors', { id: p.data.id, org_id: org.id }, ev))
  back(path, 'ok', 'Distributor updated.')
}

export async function setDistributorAliases(slug: string, fd: FormData) {
  const id0 = String(fd.get('id') ?? '')
  const path = fd.get('from') === 'detail' && /^[0-9a-f-]{36}$/.test(id0) ? `/o/${slug}/distributors/${id0}` : `/o/${slug}/distributors`
  const { sb, org } = await loadOrg(slug, path)
  const p = z.object({ id: z.string().uuid(), aliases: z.string().max(400).optional() }).safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Invalid input.')
  try { await assertPerm(sb, org.id, 'distributors.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const ev = expectedVersion(fd)
  const upd = sb.from('distributors').update({ aliases: splitAliases(p.data.aliases) }, { count: 'exact' }).eq('id', p.data.id).eq('org_id', org.id)
  const { error, count } = await (ev ? upd.eq('version', ev) : upd)
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', await whyNoRows(sb, 'distributors', { id: p.data.id, org_id: org.id }, ev))
  back(path, 'ok', 'Other names saved.')
}
