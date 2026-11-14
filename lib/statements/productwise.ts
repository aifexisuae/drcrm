// Product-wise purchase for a doctor: sale and free quantity, the value counted, and the PTR / NRV values, grouped by product and chemist.
export type PwLine = { product_id: string | null; pharmacy_id: string | null; distributor_id: string | null; quantity: number | string | null; free_quantity: number | string | null; ptr_value: number | string | null; nrv_value: number | string | null; value?: number | string | null }
export type PwRow = { product_id: string; pharmacy_id: string | null; distributor_id: string | null; sale: number; free: number; ptr: number; nrv: number; value: number }
export type PwTotals = { sale: number; free: number; ptr: number; nrv: number; value: number }
const n = (v: unknown) => Number(v ?? 0)
const r2 = (x: number) => Math.round(x * 100) / 100

export function aggregateProductWise(lines: PwLine[]): { rows: PwRow[]; totals: PwTotals } {
  const m = new Map<string, PwRow>()
  for (const l of lines) {
    if (!l.product_id) continue
    const k = `${l.product_id}|${l.pharmacy_id ?? ''}|${l.distributor_id ?? ''}`
    const r = m.get(k) ?? { product_id: l.product_id, pharmacy_id: l.pharmacy_id, distributor_id: l.distributor_id, sale: 0, free: 0, ptr: 0, nrv: 0, value: 0 }
    r.sale += n(l.quantity); r.free += n(l.free_quantity); r.ptr += n(l.ptr_value); r.nrv += n(l.nrv_value); r.value += n(l.value)
    m.set(k, r)
  }
  const rows = [...m.values()].map(r => ({ ...r, sale: r2(r.sale), free: r2(r.free), ptr: r2(r.ptr), nrv: r2(r.nrv), value: r2(r.value) }))
  const totals = rows.reduce((a, r) => ({ sale: a.sale + r.sale, free: a.free + r.free, ptr: a.ptr + r.ptr, nrv: a.nrv + r.nrv, value: a.value + r.value }), { sale: 0, free: 0, ptr: 0, nrv: 0, value: 0 })
  return { rows, totals: { sale: r2(totals.sale), free: r2(totals.free), ptr: r2(totals.ptr), nrv: r2(totals.nrv), value: r2(totals.value) } }
}

/** First and last day of the month a date falls in. */
export function monthOf(date: string): { from: string; to: string } {
  const [y, m] = date.split('-').map(Number)
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const mm = String(m).padStart(2, '0')
  return { from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, '0')}` }
}
