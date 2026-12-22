'use server'
import { z } from 'zod'
import { expectedVersion, whyNoRows } from '@/lib/master-version'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'
import { runningCodes } from '@/lib/import/rows'
import { addDefaultRates, DEFAULT_RATE_PCT } from '@/lib/commitments/default'

const Create = z.object({
  code: z.string().max(30).optional(),
  name: z.string().min(2).max(120),
  specialty: z.string().max(80).optional(),
  territory: z.string().trim().min(1).max(80),
  hq: z.string().trim().min(1).max(120),
  scheme: z.string().max(40).optional(),
  settlement_cycle: z.enum(['monthly', 'quarterly']).optional(),
  mr_user_id: z.string().uuid().optional(),
  asm_user_id: z.string().uuid().optional(),
})

/** The HQ / City must be one of the active names in the HQ / Cities list; the list's own spelling is stored. */
async function pickHq(sb: Awaited<ReturnType<typeof loadOrg>>['sb'], orgId: string, typed: string): Promise<string | null> {
  const { data } = await sb.from('hq_cities').select('name').eq('org_id', orgId).eq('active', true).limit(5000)
  const key = typed.replace(/\s+/g, ' ').trim().toLowerCase()
  return (data ?? []).find(h => h.name.replace(/\s+/g, ' ').trim().toLowerCase() === key)?.name ?? null
}

/** The Area must be one of the active names in the Areas list; the list's own spelling is stored. */
async function pickTerritory(sb: Awaited<ReturnType<typeof loadOrg>>['sb'], orgId: string, typed: string, current?: string | null): Promise<string | null> {
  const { data } = await sb.from('territories').select('name').eq('org_id', orgId).eq('active', true).limit(5000)
  const key = typed.replace(/\s+/g, ' ').trim().toLowerCase()
  if (current && current.replace(/\s+/g, ' ').trim().toLowerCase() === key) return current   // unchanged value on an existing doctor is kept
  return (data ?? []).find(t => t.name.replace(/\s+/g, ' ').trim().toLowerCase() === key)?.name ?? null
}

export async function createDoctor(slug: string, fd: FormData) {
  const path = `/o/${slug}/doctors`
  const { sb, org } = await loadOrg(slug, path)
  const p = Create.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Enter the doctor’s name (at least 2 characters), the Area and the HQ / City. All three are required.')
  try { await assertPerm(sb, org.id, 'doctors.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const hq = await pickHq(sb, org.id, p.data.hq)
  if (!hq) back(path, 'error', 'Choose the HQ / City from the list. If it is not there, add it under HQ / Cities first.')
  const territory = await pickTerritory(sb, org.id, p.data.territory)
  if (!territory) back(path, 'error', 'Choose the Area from the list. If it is not there, add it under Areas first.')
  let code = p.data.code
  if (!code) {
    // Running number: one past the highest DR- number, or the number of doctors, whichever is higher (same rule as the bulk import).
    const { count } = await sb.from('doctors').select('id', { count: 'exact', head: true }).eq('org_id', org.id)
    const { data: top } = await sb.from('doctors').select('code').eq('org_id', org.id).ilike('code', 'DR-%').order('code', { ascending: false }).limit(200)
    code = runningCodes('DR', (top ?? []).map(d => d.code as string), count ?? 0, 1)[0]
  }
  const { data: created, error } = await sb.from('doctors').insert({
    org_id: org.id, code, name: p.data.name, specialty: p.data.specialty ?? null, country: org.country,
    territory, hq, scheme: p.data.scheme ?? null, settlement_cycle: p.data.settlement_cycle ?? 'monthly', mr_user_id: p.data.mr_user_id ?? null, asm_user_id: p.data.asm_user_id ?? null,
  }).select('id').single()
  if (error) back(path, 'error', friendly(error.message, { 'doctors_org_id_code_key': `Code ${code} is already used. Enter a different code.` }))
  // New doctors start at the default percentage; change it on the Commitments page.
  const rate = await addDefaultRates(org.id, [created!.id as string])
  back(path, 'ok', `Doctor ${p.data.name} added (${code}).` + (rate.failed ? ' The default percentage could not be set. Set it under Commitments.' : ` Percentage set to ${DEFAULT_RATE_PCT}% (change it under Commitments).`))
}

const Update = z.object({
  id: z.string().uuid(),
  territory: z.string().trim().min(1).max(80),
  hq: z.string().trim().min(1).max(120),
  scheme: z.string().max(40).optional(),
  settlement_cycle: z.enum(['monthly', 'quarterly']).optional(),
  mr_user_id: z.string().uuid().optional(),
  asm_user_id: z.string().uuid().optional(),
  active: z.enum(['true', 'false']),
  cleared_till: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/).optional(),
})

export async function updateDoctor(slug: string, fd: FormData) {
  const id0 = String(fd.get('id') ?? '')
  const path = fd.get('from') === 'detail' && /^[0-9a-f-]{36}$/.test(id0) ? `/o/${slug}/doctors/${id0}` : `/o/${slug}/doctors`
  const { sb, org } = await loadOrg(slug, path)
  const p = Update.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Area and HQ / City are required.')
  const hq = await pickHq(sb, org.id, p.data.hq)
  if (!hq) back(path, 'error', 'Choose the HQ / City from the list. If it is not there, add it under HQ / Cities first.')
  const territory = await pickTerritory(sb, org.id, p.data.territory, (await sb.from('doctors').select('territory').eq('id', p.data.id).eq('org_id', org.id).maybeSingle()).data?.territory)
  if (!territory) back(path, 'error', 'Choose the Area from the list. If it is not there, add it under Areas first.')
  const ev = expectedVersion(fd)
  const upd = sb.from('doctors').update({
    territory, hq, scheme: p.data.scheme ?? null, settlement_cycle: p.data.settlement_cycle ?? 'monthly', ...(fd.has('mr_user_id') ? { mr_user_id: p.data.mr_user_id ?? null } : {}), asm_user_id: p.data.asm_user_id ?? null,   // the MR login field is only on the form when MR approval is on
    active: p.data.active === 'true', cleared_till: p.data.cleared_till || null,
  }, { count: 'exact' }).eq('id', p.data.id).eq('org_id', org.id)
  const { error, count } = await (ev ? upd.eq('version', ev) : upd)
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', await whyNoRows(sb, 'doctors', { id: p.data.id, org_id: org.id }, ev))
  back(path, 'ok', 'Doctor updated.')
}
