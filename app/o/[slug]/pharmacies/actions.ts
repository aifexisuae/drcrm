'use server'
import { z } from 'zod'
import { approveStep, approveMany, loadSettings, maySelfApprove, waitingMessage } from '@/lib/workflow'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'

const Create = z.object({
  code: z.string().max(30).optional(),
  registered_name: z.string().min(2).max(160),
  trading_name: z.string().max(160).optional(),
  address: z.string().max(300).optional(),
  tax_id_type: z.string().max(20).optional(),
  tax_id: z.string().max(40).optional(),
})

export async function createPharmacy(slug: string, fd: FormData) {
  const path = `/o/${slug}/pharmacies`
  const { sb, org } = await loadOrg(slug, path)
  const p = Create.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Enter the pharmacy’s registered name (at least 2 characters).')
  try { await assertPerm(sb, org.id, 'pharmacies.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  let code = p.data.code
  if (!code) {
    const { count } = await sb.from('pharmacies').select('id', { count: 'exact', head: true }).eq('org_id', org.id)
    code = 'PH-' + String((count ?? 0) + 1).padStart(4, '0')
  }
  const { error } = await sb.from('pharmacies').insert({
    org_id: org.id, code, registered_name: p.data.registered_name, trading_name: p.data.trading_name ?? null,
    address: p.data.address ?? null, country: org.country,
    tax_id_type: p.data.tax_id ? (p.data.tax_id_type ?? 'GSTIN') : null, tax_id: p.data.tax_id ?? null,
  })
  if (error) back(path, 'error', friendly(error.message, {
    'pharmacies_taxid_uq': 'A pharmacy with that tax ID already exists.',
    'pharmacies_org_id_code_key': `Code ${code} is already used. Enter a different code.`,
  }))
  back(path, 'ok', `Pharmacy ${p.data.registered_name} added (${code}).`)
}

/** Approves the proposed doctor–pharmacy mappings that this person may approve under the organisation's workflow settings. */
export async function approveAllMappings(slug: string) {
  const path = `/o/${slug}/pharmacies`
  const { sb, org, user } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'mappings.approve') } catch (e) { back(path, 'error', (e as Error).message) }
  const rule = (await loadSettings(sb, org.id)).mapping
  const rows: { id: string; proposed_by: string | null }[] = []
  for (let n = 0; ; n += 1000) {
    const { data } = await sb.from('doctor_pharmacy_map').select('id,proposed_by').eq('org_id', org.id).eq('status', 'proposed').order('id').range(n, n + 999)
    rows.push(...(data ?? [])); if (!data || data.length < 1000) break
  }
  const mine = maySelfApprove(rule) ? 0 : rows.filter(r => r.proposed_by === user.id).length
  let ids = rows.filter(r => maySelfApprove(rule) || r.proposed_by !== user.id).map(r => r.id)
  let waiting = 0
  if (ids.length && rule.enabled && rule.approvals_required > 1) {
    try {
      const ready = await approveMany(sb, org.id, 'mapping', ids)
      waiting = ids.length - ready.size
      ids = ids.filter(i => ready.has(i))
    } catch (e) { back(path, 'error', (e as Error).message) }
  }
  let count = 0
  for (let i = 0; i < ids.length; i += 200) {
    const { error, count: c } = await sb.from('doctor_pharmacy_map').update({ status: 'approved' }, { count: 'exact' }).eq('org_id', org.id).eq('status', 'proposed').in('id', ids.slice(i, i + 200))
    if (error) back(path, 'error', friendly(error.message))
    count += c ?? 0
  }
  const left = (mine ? ` ${mine} you proposed yourself ${mine === 1 ? 'needs' : 'need'} a second person.` : '')
    + (waiting ? ` Your approval is recorded on ${waiting} more that need ${rule.approvals_required} approvals in total.` : '')
  if (!count && !waiting) back(path, 'error', mine ? `Nothing to approve: all ${mine} awaiting mappings were proposed by you, so someone else must approve them.` : 'No mappings are waiting for approval.')
  back(path, 'ok', `Approved ${count} mapping${count === 1 ? '' : 's'}.${left}`)
}
