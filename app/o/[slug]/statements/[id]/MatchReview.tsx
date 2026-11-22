import { Submit } from '@/components/Submit'
import { saveMatches } from '../actions'
import { money } from '@/lib/format'
import type { Analysis } from '@/lib/statements/review'

type Prod = { id: string; code: string; name: string; pack: string | null }
const tone = (pct: number) => (pct >= 90 ? 'hi' : pct >= 70 ? 'mid' : 'lo')
function Pct({ v, label }: { v: number; label?: string }) {
  return <span className={`pct ${tone(v)}`} title={label}><i style={{ width: `${Math.max(4, Math.min(100, v))}%` }} /><b>{Math.round(v)}%</b></span>
}
const share = (n: number, t: number) => (t ? Math.round((100 * n) / t) : 0)

export function MatchReview({ slug, fileId, a, products, currency, canSave }: { slug: string; fileId: string; a: Analysis; products: Prod[]; currency: string; canSave: boolean }) {
  const p = a.products, c = a.chemists
  const toConfirm = p.proposals
  const chemTodo = c.rows.filter(r => r.status !== 'matched')
  const auto = c.rows.filter(r => r.status === 'matched')
  const nothing = !toConfirm.length && !chemTodo.length
  return (
    <form className="card review" action={saveMatches.bind(null, slug, fileId)}>
      <div className="review-head">
        <div><h2>Match review</h2><p className="sub">How the app understood this statement, before anything is imported. Percentages show how sure it is; where it is unsure, you choose.</p></div>
      </div>
      <div className="mtiles">
        <div className="mtile"><span>Products</span><b>{p.known}<small> of {p.total} recognised</small></b><div className="bar"><i style={{ width: `${share(p.known, p.total)}%` }} /></div><em>{toConfirm.length ? `${toConfirm.length} to confirm` : 'all recognised'}</em></div>
        <div className="mtile"><span>Chemists matched</span><b>{c.matched}<small> of {c.total}</small></b><div className="bar"><i style={{ width: `${share(c.matched, c.total)}%` }} /></div><em>by code, name or alias</em></div>
        <div className="mtile"><span>Chemists to confirm</span><b>{c.review}<small> likely</small></b><div className="bar amber"><i style={{ width: `${share(c.review, c.total)}%` }} /></div><em>a close match was found</em></div>
        <div className="mtile"><span>Not in your master</span><b>{c.none}</b><div className="bar red"><i style={{ width: `${share(c.none, c.total)}%` }} /></div><em>no close match: add or skip</em></div>
      </div>

      {toConfirm.length > 0 && (
        <section>
          <h3>Products to confirm <span className="chip amber">{toConfirm.length}</span></h3>
          <p className="sub">The distributor uses its own item codes and short names. Each suggestion is based on the name and on the unit price (value ÷ quantity), which also tells pack sizes apart.</p>
          <div className="scroll"><table className="mt">
            <thead><tr><th>On the statement</th><th>Sold</th><th>Name match</th><th>Price check</th><th>Choose the Nemus product</th></tr></thead>
            <tbody>
              {toConfirm.map((x, i) => {
                const pre = x.product && (x.confidence === 'confident' || x.confidence === 'probable') ? x.product.id : ''
                return (
                  <tr key={i}>
                    <td><b>{x.item.name}</b><br /><small className="mono">{x.item.code || 'no code'}</small>
                      <input type="hidden" name={`pn_${i}`} value={x.item.name} /><input type="hidden" name={`pc_${i}`} value={x.item.code} /></td>
                    <td>{x.item.qty}<br /><small>{x.unit !== null ? `${money(x.unit, currency)} each` : 'no value printed'}</small></td>
                    <td>{x.product ? <><Pct v={x.nameScore * 100} label="How alike the names are" /><br /><small>{x.product.code}</small></> : <small>none</small>}</td>
                    <td>{x.priceDiffPct === null ? <small>can’t check</small> : <><span className={`chip ${x.priceDiffPct <= 1 ? 'green' : x.priceDiffPct <= 5 ? 'amber' : 'red'}`}>{x.priceDiffPct <= 1 ? 'agrees' : `${x.priceDiffPct}% off`}</span><br /><small>PTR {x.ptr !== null ? money(x.ptr, currency) : '—'}</small></>}</td>
                    <td>
                      <select className="fld" name={`p_${i}`} defaultValue={pre} disabled={!canSave}>
                        <option value="">— decide later —</option>
                        {x.product && <option value={x.product.id}>★ {x.product.code} · {x.product.name} · {x.confidence}</option>}
                        {products.filter(q => q.id !== x.product?.id).map(q => <option key={q.id} value={q.id}>{q.code} · {q.name}</option>)}
                      </select>
                      <small className="why">{x.reason}</small>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table></div>
        </section>
      )}

      {chemTodo.length > 0 && (
        <section>
          <h3>Chemists to confirm <span className="chip amber">{chemTodo.length}</span></h3>
          <p className="sub">Choosing a chemist saves the distributor’s own code for it, so the same shop matches by itself next month. The percentage combines name and address. “No match” rows are probably not Nemus chemists: leave them, they will wait in Exceptions.</p>
          <div className="scroll"><table className="mt">
            <thead><tr><th>On the statement</th><th>Lines / value</th><th>Best match</th><th>Choose the chemist</th></tr></thead>
            <tbody>
              {chemTodo.map((r, i) => {
                const top = r.candidates[0]
                return (
                  <tr key={i}>
                    <td><b>{r.raw.replace(/(?:^|\s)[A-Za-z]{0,3}\d{3,9}\s*$/, '')}</b><br />{r.code ? <small className="mono">code {r.code}</small> : <small>no code printed</small>}<input type="hidden" name={`cr_${i}`} value={r.raw} /></td>
                    <td>{r.lines}<br /><small>{money(r.value, currency)}</small></td>
                    <td>{top ? <><Pct v={top.score} label={top.why} /><br /><small>{top.why}</small></> : <span className="chip red">no match</span>}</td>
                    <td>
                      <select className="fld" name={`c_${i}`} defaultValue={top?.strong ? top.id : ''} disabled={!canSave}>
                        <option value="">{r.candidates.length ? '— leave for Exceptions —' : '— not a Nemus chemist —'}</option>
                        {r.candidates.map(k => <option key={k.id} value={k.id}>{Math.round(k.score)}% · {k.name}{k.address ? ` · ${k.address.slice(0, 40)}` : ''}</option>)}
                      </select>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table></div>
        </section>
      )}

      {nothing && <p className="sub">Everything on this statement was recognised. You can extract now.</p>}
      {auto.length > 0 && (
        <details className="autolist"><summary>{auto.length} chemist(s) already matched automatically</summary>
          <div className="scroll"><table className="mt"><tbody>{auto.slice(0, 200).map((r, i) => <tr key={i}><td>{r.raw}</td><td><span className="chip green">{r.method}</span></td></tr>)}</tbody></table></div>
        </details>
      )}
      {canSave && (toConfirm.length > 0 || chemTodo.length > 0) && (
        <div className="savebar"><Submit className="btn pri">Save these matches</Submit><span className="sub">Saves what is selected above. Rows left on “decide later” are skipped. Then extract below.</span></div>
      )}
    </form>
  )
}
