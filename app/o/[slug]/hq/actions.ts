'use server'
import { z } from 'zod'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'

const Add = z.object({ name: z.string().trim().min(1).max(120) })

export async function addHq(slug: string, fd: FormData) {
  const path = `/o/${slug}/hq`
  const { sb, org } = await loadOrg(slug, path)
  const p = Add.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Enter the HQ / City name.')
  try { await assertPerm(sb, org.id, 'doctors.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const { error } = await sb.from('hq_cities').insert({ org_id: org.id, name: p.data.name })
  if (error) back(path, 'error', friendly(error.message, { hq_cities_org_name: `${p.data.name} is already in the list.` }))
  back(path, 'ok', `${p.data.name} added.`)
}

const Toggle = z.object({ id: z.string().uuid(), active: z.enum(['true', 'false']) })

/** Switching an HQ off only removes it from the choices for new doctors; doctors already on it keep it. */
export async function setHqActive(slug: string, fd: FormData) {
  const path = `/o/${slug}/hq`
  const { sb, org } = await loadOrg(slug, path)
  const p = Toggle.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Invalid input.')
  const { error, count } = await sb.from('hq_cities').update({ active: p.data.active === 'true' }, { count: 'exact' }).eq('id', p.data.id).eq('org_id', org.id)
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', 'Not permitted or not found.')
  back(path, 'ok', p.data.active === 'true' ? 'HQ / City switched on.' : 'HQ / City switched off.')
}
