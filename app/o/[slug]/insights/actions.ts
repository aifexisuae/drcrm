'use server'
import { loadOrg, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function saveTarget(slug: string, month: string, dist: string, fd: FormData) {
  const path = `/o/${slug}/insights?month=${month}${dist ? `&dist=${dist}` : ''}`
  const { sb, org } = await loadOrg(slug, path)
  const raw = String(fields(fd).amount ?? '').replace(/,/g, '').trim()
  const amount = raw === '' ? null : Number(raw)
  if (amount !== null && (!Number.isFinite(amount) || amount < 0)) back(path, 'error', 'Enter the target as a number, or leave it blank to remove it.')
  if (!/^\d{4}-\d{2}$/.test(month) || (dist && !uuid.test(dist))) back(path, 'error', 'Choose a month first.')
  const { error } = await sb.rpc('save_sales_target', { p_org: org.id, p_month: `${month}-01`, p_dist: dist || null, p_amount: amount })
  if (error) back(path, 'error', friendly(error.message))
  back(path, 'ok', amount === null ? 'Target removed.' : 'Target saved.')
}
