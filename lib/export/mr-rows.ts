import { SPECS } from '@/lib/import/rows'

/** Download rows for the MR lists. The header row is the import template's own, so the file can be edited and uploaded back. */
const head = (k: 'mrs' | 'productmrs' | 'doctormrs' | 'mrtargets') => SPECS[k].columns.map(c => c.label)

export type MrRow = { id: string; code: string; name: string; joined_on: string | null; left_on: string | null }
export function mrExport(mrs: MrRow[], hqsOf: Map<string, string[]>): unknown[][] {
  return [head('mrs'), ...mrs.map(m => [m.code, m.name, (hqsOf.get(m.id) ?? []).join('; '), m.joined_on ?? '', m.left_on ?? ''])]
}

export type LinkRow = { owner_code: string; mr_code: string; valid_from: string; valid_to: string | null }
export function linkExport(kind: 'productmrs' | 'doctormrs', rows: LinkRow[]): unknown[][] {
  return [head(kind), ...rows.map(r => [...(kind === 'productmrs' ? [r.mr_code, r.owner_code] : [r.owner_code, r.mr_code]), r.valid_from, r.valid_to ?? ''])]
}

export type TargetRow = { mr_code: string; product_code: string; month: string; target_value: number | string | null; target_qty: number | string | null }
export function targetExport(rows: TargetRow[]): unknown[][] {
  return [head('mrtargets'), ...rows.map(r => [r.mr_code, r.product_code, String(r.month).slice(0, 7), r.target_value ?? '', r.target_qty ?? ''])]
}
