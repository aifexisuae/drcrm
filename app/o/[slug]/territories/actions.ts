'use server'
import { z } from 'zod'
import { expectedVersion, whyNoRows } from '@/lib/master-version'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'

const Add = z.object({ name: z.string().trim().min(1).max(80) })

export async function addTerritory(slug: string, fd: FormData) {
  const path = `/o/${slug}/territories`
  const { sb, org } = await loadOrg(slug, path)
  const p = Add.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Enter the Territory name.')
  try { await assertPerm(sb, org.id, 'doctors.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const { error } = await sb.from('territories').insert({ org_id: org.id, name: p.data.name })
  if (error) back(path, 'error', friendly(error.message, { territories_org_name: `${p.data.name} is already in the list.` }))
  back(path, 'ok', `${p.data.name} added.`)
}

const Toggle = z.object({ id: z.string().uuid(), active: z.enum(['true', 'false']) })

/** Switching a Territory off only removes it from the choices for new doctors; doctors already on it keep it. */
export async function setTerritoryActive(slug: string, fd: FormData) {
  const path = `/o/${slug}/territories`
  const { sb, org } = await loadOrg(slug, path)
  const p = Toggle.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Invalid input.')
  const ev = expectedVersion(fd)
  const upd = sb.from('territories').update({ active: p.data.active === 'true' }, { count: 'exact' }).eq('id', p.data.id).eq('org_id', org.id)
  const { error, count } = await (ev ? upd.eq('version', ev) : upd)
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', await whyNoRows(sb, 'territories', { id: p.data.id, org_id: org.id }, ev))
  back(path, 'ok', p.data.active === 'true' ? 'Territory switched on.' : 'Territory switched off.')
}
