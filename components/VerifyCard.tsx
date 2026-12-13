import { pageAllWaves } from '@/lib/parallel'
import { money, day } from '@/lib/format'
import { byChemist, compareWithPrevious, verifyStatement, type VState } from '@/lib/statements/verify'
import type { Totals } from '@/lib/sales'

type Sb = { from: (t: string) => any }
const ICON: Record<VState, string> = { ok: '✓', warn: '!', info: 'i' }
const addDays = (d: string, k: number) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + k); return t.toISOString().slice(0, 10) }

/** Cross-checks for one imported statement, worked out from lines already stored. Reads only; nothing is changed. */
export async function VerifyCard(p: {
  sb: Sb; orgId: string; cur: string
  file: { id: string; distributor_id: string; period_start: string; period_end: string; row_count: number | null }
  ledger: Totals; heldBack: number
  counts: { skipped?: number; repeated?: number; alreadyImported?: number; readNote?: string } | null
}) {
  const { sb, file } = p
  const days = Math.max(1, Math.round((new Date(file.period_end).getTime() - new Date(file.period_start).getTime()) / 86400000) + 1)
  const prevTo = addDays(file.period_start, -1), prevFrom = addDays(prevTo, -(days - 1))
  const [lines, ledgerRows, prevRows] = await Promise.all([
    pageAllWaves<{ id: string; match_method: string | null }>((a, b) => sb.from('statement_lines').select('id,match_method').eq('file_id', file.id).order('id').range(a, b)),
    pageAllWaves<{ id: string; category: string; pharmacy_id: string | null; pharmacy_name_raw: string; value: number; quantity: number | null }>((a, b) =>
      sb.from('sales_ledger').select('id,category,pharmacy_id,pharmacy_name_raw,value,quantity').eq('file_id', file.id).order('id').range(a, b)),
    pageAllWaves<{ pharmacy_id: string | null; pharmacy_name_raw: string; value: number }>((a, b) =>
      sb.from('sales_ledger').select('id,pharmacy_id,pharmacy_name_raw,value').eq('org_id', p.orgId).eq('distributor_id', file.distributor_id).neq('file_id', file.id)
        .gte('txn_date', prevFrom).lte('txn_date', prevTo).order('id').range(a, b)),
  ])
  const method = new Map(lines.map(l => [l.id, l.match_method]))
  const weakRows = ledgerRows.filter(r => r.category === 'commissionable' && method.get(r.id) === 'fuzzy')
  const weakBy = byChemist(weakRows)
  const compare = prevRows.length ? compareWithPrevious(byChemist(ledgerRows), byChemist(prevRows)) : null
  const fmt = (n: number) => money(n, p.cur)
  const v = verifyStatement({
    fmt, rowCount: file.row_count, allLines: lines.length, heldBack: p.heldBack,
    ledgerLines: ledgerRows.length, categories: p.ledger,
    noQuantity: ledgerRows.filter(r => r.quantity === null).length,
    counts: p.counts,
    weak: { lines: weakRows.length, value: weakRows.reduce((t, r) => t + Number(r.value), 0), chemists: weakBy.size, names: [...weakBy.values()].sort((a, b) => b.value - a.value).slice(0, 5).map(x => x.name) },
    compare, prevLabel: `${day(prevFrom)} to ${day(prevTo)}`,
  })
  return (
    <section className="card vf" aria-label="Verification">
      <div className="sp-head">
        <div><h2>Verification</h2><p className="sub" style={{ margin: 0 }}>Cross-checks of what was read, worked out from the saved lines. They change nothing.</p></div>
        {v.warnings ? <span className="chip amber">{v.warnings} to look at</span> : <span className="chip green">All checks passed</span>}
      </div>
      <ul className="vf-list">
        {v.checks.map(c => (
          <li key={c.key} className={`vf-row ${c.state}`}>
            <span className="vf-dot" aria-hidden="true">{ICON[c.state]}</span>
            <div><b>{c.label}</b><span className="vf-detail">{c.detail}</span></div>
          </li>
        ))}
      </ul>
    </section>
  )
}
