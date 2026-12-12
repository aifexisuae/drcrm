import 'server-only'
import type { OrgCtx } from '@/lib/auth'
import { can } from '@/lib/auth'
import { chunk, mapPool, pageAllWaves } from '@/lib/parallel'
import { day } from '@/lib/format'
import { foldLines, severityOf, type Item, type LineRow, type TypeKey } from './items'

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Every open problem the person may see, as one row per cause. Read-only: nothing here changes any record. Each source is read only if the person has its permission. */
export async function loadWorkbench(ctx: OrgCtx): Promise<{ items: Item[]; distributors: { id: string; name: string }[] }> {
  const { sb, org } = ctx
  const o = org.id as string, slug = org.slug as string
  const base = `/o/${slug}`
  const stm = can(ctx, 'statements.view'), exc = can(ctx, 'exceptions.view'), set = can(ctx, 'settlements.view'), phm = can(ctx, 'pharmacies.view')
  const { data: ds } = await sb.from('distributors').select('id,name').eq('org_id', o).order('name')
  const dist = new Map((ds ?? []).map(d => [d.id as string, d.name as string]))
  const dn = (id: string | null) => (id ? dist.get(id) ?? '' : '')
  const items: Item[] = []
  const push = (type: TypeKey, x: Omit<Item, 'type' | 'severity'>) => items.push({ type, severity: severityOf(type), ...x })

  const foldTo = (type: TypeKey, rows: LineRow[], title: (n: string) => string, detail: string, href: string, go: string) => {
    for (const g of foldLines(rows)) push(type, { key: `${type}:${g.distributorId ?? ''}:${g.name.toLowerCase()}`, title: title(g.name), detail: `${detail} · ${g.lines} line${g.lines === 1 ? '' : 's'}`, distributorId: g.distributorId, distributor: dn(g.distributorId), from: g.from, to: g.to, lines: g.lines, value: g.value, since: g.since, href, go })
  }
  const lineRow = (l: any, name: string, since?: string): LineRow => ({ distributorId: l.distributor_id ?? null, name, date: String(l.txn_date), value: Number(l.value ?? 0), since: since ?? String(l.created_at ?? l.txn_date) })

  await Promise.all([
    exc ? (async () => {
      const ex = await pageAllWaves<any>((a, b) => sb.from('match_exceptions').select('id,line_id,kind,created_at').eq('org_id', o).eq('status', 'open').order('created_at').order('id').range(a, b))
      const ids = [...new Set(ex.map(e => e.line_id).filter(Boolean))] as string[]
      const got = (await mapPool(chunk(ids, 150), 4, async part => (await sb.from('statement_lines').select('id,distributor_id,pharmacy_name_raw,txn_date,value').eq('org_id', o).in('id', part)).data ?? [])).flat() as any[]
      const line = new Map(got.map(l => [l.id as string, l]))
      const by: Record<TypeKey, LineRow[]> = { unmatched_chemist: [], duplicate: [], conflict: [], floating: [], no_product: [], no_doctor: [], failed_statement: [], missing_statement: [], late_statement: [], on_hold: [] }
      for (const e of ex) {
        const l = line.get(e.line_id); if (!l) continue
        const t: TypeKey = e.kind === 'duplicate' ? 'duplicate' : e.kind === 'conflict' ? 'conflict' : 'unmatched_chemist'
        by[t].push(lineRow(l, l.pharmacy_name_raw ?? 'Unknown name', e.created_at))
      }
      foldTo('unmatched_chemist', by.unmatched_chemist, n => `“${n}” could not be matched to a chemist`, 'One decision can clear every line with this name', `${base}/exceptions`, 'Open Exceptions')
      foldTo('duplicate', by.duplicate, n => `Possible duplicate: ${n}`, 'Counted once until you confirm', `${base}/exceptions`, 'Open Exceptions')
      foldTo('conflict', by.conflict, n => `Conflicting match: ${n}`, 'Two chemists could fit', `${base}/exceptions`, 'Open Exceptions')
    })() : null,
    stm ? (async () => {
      const [fl, np, files, exp] = await Promise.all([
        pageAllWaves<any>((a, b) => sb.from('statement_lines').select('distributor_id,pharmacy_name_raw,txn_date,value,created_at').eq('org_id', o).eq('match_status', 'floating').order('id').range(a, b)),
        pageAllWaves<any>((a, b) => sb.from('statement_lines').select('distributor_id,sku,txn_date,value,created_at').eq('org_id', o).eq('match_status', 'no_product').order('id').range(a, b)),
        sb.from('statement_files').select('id,filename,distributor_id,period_start,period_end,created_at,error').eq('org_id', o).eq('status', 'failed').order('created_at', { ascending: false }).limit(500),
        sb.from('expected_statement_status').select('id,distributor_id,period_start,period_end,due_date,state,days_overdue').eq('org_id', o).in('state', ['overdue', 'awaiting']).limit(1000),
      ])
      foldTo('floating', fl.map(l => lineRow(l, l.pharmacy_name_raw ?? 'Unknown name')), n => `“${n}” is not in the chemist master`, 'Add the chemist, or leave it as floating', `${base}/floating`, 'Open Floating')
      foldTo('no_product', np.map(l => lineRow(l, l.sku || 'Unknown product')), n => `Product “${n}” is not in the product list`, 'Left out of settlement until added', `${base}/floating?tab=products`, 'Open Floating')
      for (const f of files.data ?? []) push('failed_statement', { key: `failed:${f.id}`, title: `${f.filename} did not finish`, detail: f.error || 'Nothing was saved. Retry or upload again.', distributorId: f.distributor_id, distributor: dn(f.distributor_id), from: f.period_start, to: f.period_end, lines: null, value: null, since: f.created_at, href: `${base}/statements/${f.id}`, go: 'Open statement' })
      for (const e of exp.data ?? []) {
        const late = e.state === 'overdue'
        push(late ? 'missing_statement' : 'late_statement', { key: `exp:${e.id}`, title: `${dn(e.distributor_id) || 'A distributor'}: statement ${late ? 'not received' : 'due'}`, detail: late ? `Due ${day(e.due_date)}, ${e.days_overdue} day${e.days_overdue === 1 ? '' : 's'} overdue` : `Due ${day(e.due_date)}`, distributorId: e.distributor_id, distributor: dn(e.distributor_id), from: e.period_start, to: e.period_end, lines: null, value: null, since: e.due_date, href: `${base}/reporting?state=${e.state}`, go: 'Open tracker' })
      }
    })() : null,
    stm && phm ? (async () => {
      const nd = await pageAllWaves<any>((a, b) => sb.from('sales_ledger').select('pharmacy_id,txn_date,value').eq('org_id', o).eq('category', 'no_doctor').order('id').range(a, b))
      const ids = [...new Set(nd.map(r => r.pharmacy_id).filter(Boolean))] as string[]
      const names = new Map<string, string>()
      for (const part of chunk(ids, 150)) for (const p of (await sb.from('pharmacies').select('id,registered_name').eq('org_id', o).in('id', part)).data ?? []) names.set(p.id, p.registered_name)
      foldTo('no_doctor', nd.map(r => ({ distributorId: null, name: names.get(r.pharmacy_id) ?? 'Unknown chemist', date: String(r.txn_date), value: Number(r.value ?? 0), since: String(r.txn_date) })), n => `Chemist “${n}” has no doctor linked`, 'Reporting only until a doctor is linked', `${base}/mappings`, 'Open Mappings')
    })() : null,
    set ? (async () => {
      const [hold, docs] = await Promise.all([
        sb.from('settlements').select('id,doctor_id,period_start,period_end,hold_reason,created_at').eq('org_id', o).eq('status', 'on_hold').limit(500),
        sb.from('doctors').select('id,name').eq('org_id', o).limit(20000),
      ])
      const dr = new Map((docs.data ?? []).map(d => [d.id as string, d.name as string]))
      for (const s of hold.data ?? []) push('on_hold', { key: `hold:${s.id}`, title: `Settlement for ${dr.get(s.doctor_id) ?? 'a doctor'} is on hold`, detail: s.hold_reason || 'Held for review', distributorId: null, distributor: '', from: s.period_start, to: s.period_end, lines: null, value: null, since: s.created_at, href: `${base}/settlements/${s.id}`, go: 'Open settlement' })
    })() : null,
  ])
  return { items, distributors: (ds ?? []).map(d => ({ id: d.id as string, name: d.name as string })) }
}
