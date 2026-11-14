import { money } from '@/lib/format'
import type { PwRow, PwTotals } from '@/lib/statements/productwise'

type Names = Record<string, string>
/** Product-wise purchase table. Free quantity is shown but is not valued or counted in the payable. */
export function ProductWiseTable({ rows, totals, products, pharmacies, distributors, currency }: {
  rows: PwRow[]; totals: PwTotals; products: Record<string, { code: string; name: string; pack: string | null }>; pharmacies: Names; distributors: Names; currency: string
}) {
  const sorted = [...rows].sort((a, b) => (products[a.product_id]?.name ?? '').localeCompare(products[b.product_id]?.name ?? '') || (pharmacies[a.pharmacy_id ?? ''] ?? '').localeCompare(pharmacies[b.pharmacy_id ?? ''] ?? ''))
  return (
    <table>
      <thead><tr><th>Product</th><th>Chemist</th><th>Distributor</th><th>Sale qty</th><th>Free qty</th><th>Value counted</th><th>PTR value</th><th>NRV value</th></tr></thead>
      <tbody>
        {sorted.map((r, i) => {
          const p = products[r.product_id]
          return (
            <tr key={i}>
              <td>{p?.name ?? r.product_id.slice(0, 8)}{p?.pack ? <small> · {p.pack}</small> : null}<br /><small className="mono">{p?.code}</small></td>
              <td>{pharmacies[r.pharmacy_id ?? ''] ?? '—'}</td><td>{distributors[r.distributor_id ?? ''] ?? '—'}</td>
              <td>{r.sale}</td><td>{r.free}</td><td>{money(r.value, currency)}</td><td>{money(r.ptr, currency)}</td><td>{money(r.nrv, currency)}</td>
            </tr>
          )
        })}
        <tr><td colSpan={3}><b>Total</b></td><td><b>{totals.sale}</b></td><td><b>{totals.free}</b></td><td><b>{money(totals.value, currency)}</b></td><td><b>{money(totals.ptr, currency)}</b></td><td><b>{money(totals.nrv, currency)}</b></td></tr>
      </tbody>
    </table>
  )
}
