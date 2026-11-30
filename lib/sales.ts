export type Category = 'commissionable' | 'no_doctor' | 'floating' | 'no_product'
export const CATEGORIES: { key: Category; letter: 'A' | 'B' | 'C' | 'D'; cls: 'a' | 'b' | 'c' | 'd'; label: string; note: string }[] = [
  { key: 'commissionable', letter: 'A', cls: 'a', label: 'Commissionable', note: 'Chemist found and linked to a doctor. Counts in settlement.' },
  { key: 'no_doctor', letter: 'B', cls: 'b', label: 'Chemist, no doctor', note: 'Chemist found, but no doctor is linked yet. Reporting only; becomes A when a doctor is linked.' },
  { key: 'floating', letter: 'C', cls: 'c', label: 'Floating', note: 'Chemist is on the statement but not in your chemist master. Reporting only; becomes A or B when the chemist is added.' },
  { key: 'no_product', letter: 'D', cls: 'd', label: 'Product not in list', note: 'The product on the statement is not in your product list, so it was left out of the calculation. Reporting only; add the product and extract again.' },
]
export const catOf = (k: string) => CATEGORIES.find(c => c.key === k)

export type Totals = Record<Category, { lines: number; chemists: number; value: number }>
export const emptyTotals = (): Totals => ({ commissionable: { lines: 0, chemists: 0, value: 0 }, no_doctor: { lines: 0, chemists: 0, value: 0 }, floating: { lines: 0, chemists: 0, value: 0 }, no_product: { lines: 0, chemists: 0, value: 0 } })

type Rpc = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown }> }
/** Lines, chemists and value per category for a filter (any of period, distributor, statement file). */
export async function salesTotals(sb: Rpc, o: { org: string; from?: string | null; to?: string | null; dist?: string | null; file?: string | null }): Promise<Totals> {
  const { data } = await sb.rpc('sales_ledger_totals', { p_org: o.org, p_from: o.from ?? null, p_to: o.to ?? null, p_dist: o.dist ?? null, p_file: o.file ?? null })
  const t = emptyTotals()
  for (const r of (data ?? []) as { category: Category; lines: number | string; chemists: number | string; value: number | string }[]) {
    if (t[r.category]) t[r.category] = { lines: Number(r.lines), chemists: Number(r.chemists), value: Number(r.value) }
  }
  return t
}
