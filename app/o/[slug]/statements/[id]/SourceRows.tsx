import Link from 'next/link'
import type { loadOrg } from '@/lib/auth'
import { chemistName, money } from '@/lib/format'

const OUTCOMES = ['imported', 'review', 'duplicate', 'excluded', 'unreadable'] as const
type Outcome = typeof OUTCOMES[number]
const LABEL: Record<Outcome, string> = { imported: 'Imported', review: 'Held for review', duplicate: 'Duplicate', excluded: 'Excluded', unreadable: 'Unreadable' }
const CHIP: Record<Outcome, string> = { imported: 'chip green', review: 'chip amber', duplicate: 'chip blue', excluded: 'chip', unreadable: 'chip red' }
const PAGE = 50

type Summary = { rows: { outcome: Outcome; rows: number; amount: string | number | null; unknown: number }[]; lines: { n: number; value: string | number } }

/** Every data row of the file and what became of it, with counts and amounts that reconcile to the saved sales lines. */
export async function SourceRows({ ctx, id, slug, cur, sp }: { ctx: Awaited<ReturnType<typeof loadOrg>>; id: string; slug: string; cur: string; sp: Record<string, string> }) {
  const { data: sum } = await ctx.sb.rpc('statement_source_summary', { p_file: id })
  const s = sum as Summary | null
  const by = new Map((s?.rows ?? []).map(r => [r.outcome, r]))
  const total = (s?.rows ?? []).reduce((a, r) => a + r.rows, 0)
  if (!s || !total) {
    return <div className="card"><h2 style={{ marginTop: 0 }}>Source rows</h2><p className="sub">The row-by-row account was not recorded for this statement (it was extracted before this feature existed). Clear and extract it again to see every row here.</p></div>
  }
  const pick = OUTCOMES.includes(sp.rows as Outcome) ? (sp.rows as Outcome) : null
  const pg = Math.max(0, Number(sp.rp) || 0)
  let q = ctx.sb.from('statement_source_rows').select('row_no,outcome,reason,classification,amount,detail,batch_no,expiry_date,rate,scheme_pct,free_qty,tax_amount').eq('file_id', id).order('row_no').range(pg * PAGE, pg * PAGE + PAGE - 1)
  if (pick) q = q.eq('outcome', pick)
  const { data: rows } = await q
  const shown = pick ? by.get(pick)?.rows ?? 0 : total
  const num = (v: string | number | null | undefined) => (v === null || v === undefined ? 0 : Number(v))
  const kept = num(by.get('imported')?.amount) + num(by.get('review')?.amount)
  const saved = num(s.lines.value)
  const agrees = Math.abs(kept - saved) < 0.005
  const keptUnknown = (by.get('imported')?.unknown ?? 0) + (by.get('review')?.unknown ?? 0)
  const href = (o: Outcome | null, p = 0) => `/o/${slug}/statements/${id}?${[o ? `rows=${o}` : '', p ? `rp=${p}` : ''].filter(Boolean).join('&')}#source-rows`

  return (
    <div className="card" id="source-rows">
      <h2 style={{ marginTop: 0 }}>Source rows</h2>
      <p className="sub">Every data row of the file and what became of it. Amounts are on the file&apos;s value basis in {cur}; credit notes and returns are negative.</p>
      <div className="scroll"><table>
        <thead><tr><th>Outcome</th><th className="num">Rows</th><th className="num">Amount</th></tr></thead>
        <tbody>
          {OUTCOMES.map(o => { const r = by.get(o); return (
            <tr key={o}>
              <td><Link href={href(o)}><span className={CHIP[o]}>{LABEL[o]}</span></Link></td>
              <td className="num">{r?.rows ?? 0}</td>
              <td className="num">{r ? <>{money(num(r.amount), cur)}{r.unknown ? <small> + {r.unknown} unknown</small> : null}</> : '—'}</td>
            </tr>) })}
          <tr><td><b>All rows in the file</b></td><td className="num"><b>{total}</b></td><td /></tr>
        </tbody>
      </table></div>
      <p className="sub" style={{ marginTop: 12 }}>
        {agrees && !keptUnknown
          ? <>Check: imported plus held-for-review amounts ({money(kept, cur)}) equal the {s.lines.n} saved sales line(s) ({money(saved, cur)}).</>
          : keptUnknown
            ? <>{keptUnknown} imported row(s) have an unknown amount, so the saved total ({money(saved, cur)}) cannot be checked against the rows.</>
            : <><b>The rows add up to {money(kept, cur)} but the saved lines add up to {money(saved, cur)}.</b> Please tell your administrator.</>}
      </p>
      <p style={{ marginBottom: 8 }}>
        Show: <Link href={href(null)}>{pick ? 'all rows' : <b>all rows</b>}</Link>
        {OUTCOMES.map(o => <span key={o}> · <Link href={href(o)}>{pick === o ? <b>{LABEL[o]}</b> : LABEL[o]}</Link></span>)}
      </p>
      <div className="scroll"><table>
        <thead><tr><th className="num">Row</th><th>Outcome</th><th>Reference</th><th>Date</th><th>Chemist</th><th>Item</th><th className="num">Amount</th><th>Batch</th><th>Expiry</th><th className="num">Rate</th><th className="num">Scheme %</th><th className="num">Free</th><th className="num">Tax</th><th>Other columns</th><th>Why</th></tr></thead>
        <tbody>{(rows ?? []).map(r => {
          const d = (r.detail ?? {}) as Record<string, string | null>
          return (
            <tr key={r.row_no}>
              <td className="num">{r.row_no}</td>
              <td><span className={CHIP[r.outcome as Outcome]}>{LABEL[r.outcome as Outcome]}</span>{r.classification && r.classification !== 'matched' ? <><br /><small>{r.classification}</small></> : null}</td>
              <td>{d.ref ?? ''}</td><td>{d.date ?? ''}</td><td>{chemistName(d.chemist)}</td><td>{d.item ?? ''}</td>
              <td className="num">{r.amount === null ? <i>unknown</i> : money(Number(r.amount), cur)}{r.amount === null && d.raw_amount ? <><br /><small>file says “{d.raw_amount}”</small></> : null}</td>
              <td>{r.batch_no ?? ''}</td><td>{r.expiry_date ?? ''}</td>
              <td className="num">{r.rate === null ? '' : Number(r.rate).toFixed(2)}</td><td className="num">{r.scheme_pct === null ? '' : Number(r.scheme_pct)}</td>
              <td className="num">{r.free_qty === null ? '' : Number(r.free_qty)}</td><td className="num">{r.tax_amount === null ? '' : money(Number(r.tax_amount), cur)}</td>
              <td><small>{Object.entries(d).filter(([k, v]) => k.startsWith('col:') && v).map(([k, v]) => `${k.slice(4)}: ${v}`).join(' · ')}</small></td>
              <td><small>{r.reason ?? ''}</small></td>
            </tr>)
        })}</tbody>
      </table></div>
      <p className="sub" style={{ marginTop: 12 }}>
        Showing {shown ? pg * PAGE + 1 : 0}–{Math.min(shown, pg * PAGE + PAGE)} of {shown}.
        {pg > 0 && <> <Link href={href(pick, pg - 1)}>Previous</Link></>}
        {(pg + 1) * PAGE < shown && <> <Link href={href(pick, pg + 1)}>Next</Link></>}
      </p>
    </div>
  )
}
