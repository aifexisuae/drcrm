'use server'
import { loadOrg, can } from '@/lib/auth'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { readTable, kindOf } from '@/lib/statements/read'
import { mappingCovers } from '@/lib/settlements/calc'
import { compare, parseTheirs, toCsv, type Line, type Status } from '@/lib/reconcile'

export type ReconcileResult = {
  ok: boolean; error?: string; from?: string; to?: string; basis?: string; amountHeader?: string
  lines?: Line[]; summary?: Record<Status, number>; csv?: string; notes?: string[]; theirsTotal?: number; appTotal?: number
}

const day = /^\d{4}-\d{2}-\d{2}$/
const r2 = (x: number) => Math.round(x * 100) / 100

export async function reconcile(slug: string, _prev: ReconcileResult | null, fd: FormData): Promise<ReconcileResult> {
  const ctx = await loadOrg(slug, `/o/${slug}/reconcile`)
  if (!can(ctx, 'reports.export')) return { ok: false, error: 'You do not have permission to reconcile (reports.export).' }
  const from = String(fd.get('from') ?? ''), to = String(fd.get('to') ?? '')
  const basis = fd.get('basis') === 'payable' ? 'payable' : 'business'
  const tol = Math.max(0, Number(fd.get('tolerance') ?? 1)) || 1
  const file = fd.get('file')
  if (!day.test(from) || !day.test(to) || to < from) return { ok: false, error: 'Choose the period: from and to dates.' }
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: 'Choose your consolidation sheet (.csv or .xlsx).' }
  if (file.size > 4 * 1024 * 1024) return { ok: false, error: 'The file is larger than 4 MB.' }
  if (!['csv', 'xlsx'].includes(kindOf(file.name))) return { ok: false, error: 'Upload the sheet as .csv or .xlsx.' }
  let table: unknown[][]
  try { table = await readTable(Buffer.from(await file.arrayBuffer()), file.name) } catch (e) { return { ok: false, error: (e as Error).message } }
  const t = parseTheirs(table, String(fd.get('amount_column') ?? '').trim() || undefined)
  if (t.fatal) return { ok: false, error: t.fatal }

  // Doctors in scope are those the signed-in person can see; the lines are read with the service client after that check.
  const { sb, org } = ctx
  const { data: docs } = await sb.from('doctors').select('id,code,name').eq('org_id', org.id).limit(20000)
  const ids = (docs ?? []).map(d => d.id as string)
  const admin = supabaseAdmin()
  const app = new Map<string, number>()
  const notes = t.errors.map(e => `Row ${e.row}: ${e.message}`)
  if (basis === 'payable') {
    for (let i = 0; i < ids.length; i += 200) {
      const { data } = await admin.from('settlements').select('doctor_id,payable,period_start,period_end,status').eq('org_id', org.id).in('doctor_id', ids.slice(i, i + 200)).neq('status', 'void')
      for (const s of data ?? []) if (s.period_start >= from && s.period_end <= to) app.set(s.doctor_id, r2((app.get(s.doctor_id) ?? 0) + Number(s.payable)))
    }
  } else {
    const { data: maps } = await admin.from('doctor_pharmacy_map').select('doctor_id,pharmacy_id,valid_from,valid_to').eq('org_id', org.id).eq('status', 'approved').in('doctor_id', ids.slice(0, 5000))
    const byPh = new Map<string, { doctor_id: string; valid_from: string; valid_to: string | null }[]>()
    for (const m of maps ?? []) byPh.set(m.pharmacy_id, [...(byPh.get(m.pharmacy_id) ?? []), m])
    const phIds = [...byPh.keys()]
    for (let i = 0; i < phIds.length; i += 100) {
      for (let a = 0; ; a += 1000) {
        const { data, error } = await admin.from('statement_lines').select('pharmacy_id,value,txn_date').eq('org_id', org.id).eq('match_status', 'matched')
          .in('pharmacy_id', phIds.slice(i, i + 100)).gte('txn_date', from).lte('txn_date', to).order('id').range(a, a + 999)
        if (error) return { ok: false, error: error.message }
        for (const l of data ?? []) for (const m of byPh.get(l.pharmacy_id) ?? []) if (mappingCovers(m, l.txn_date)) app.set(m.doctor_id, r2((app.get(m.doctor_id) ?? 0) + Number(l.value)))
        if (!data || data.length < 1000) break
      }
    }
    if ((docs ?? []).length === 0) notes.push('No doctors are visible to you, so nothing could be compared.')
  }
  const res = compare(t.rows, (docs ?? []).map(d => ({ code: d.code as string, name: d.name as string, amount: app.get(d.id as string) ?? 0 })), tol)
  const theirsTotal = r2(t.rows.reduce((a, r) => a + r.amount, 0))
  const appTotal = r2(res.lines.reduce((a, l) => a + (l.app ?? 0), 0))
  return { ok: true, from, to, basis, amountHeader: t.amountHeader, lines: res.lines, summary: res.summary, csv: toCsv(res.lines), notes, theirsTotal, appTotal }
}
