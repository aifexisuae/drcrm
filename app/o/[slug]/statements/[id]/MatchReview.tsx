import { Submit } from '@/components/Submit'
import { Tabs } from '@/components/Tabs'
import { ApplyMatches } from '@/components/ApplyMatches'
import { reviewAction } from '../actions'
import { money } from '@/lib/format'
import type { Analysis } from '@/lib/statements/review'
import { triage } from '@/lib/statements/triage'

type Prod = { id: string; code: string; name: string; pack: string | null }
type Saved = Record<string, { target: string | null; decision: string }>
const tone = (pct: number) => (pct >= 90 ? 'hi' : pct >= 70 ? 'mid' : 'lo')
function Pct({ v, label }: { v: number; label?: string }) {
  return <span className={`pct ${tone(v)}`} title={label}><i style={{ width: `${Math.max(4, Math.min(100, v))}%` }} /><b>{Math.round(v)}%</b></span>
}
const share = (n: number, t: number) => (t ? Math.round((100 * n) / t) : 0)

function Decide({ name, value, disabled }: { name: string; value: string; disabled: boolean }) {
  return (
    <div className="decide" role="radiogroup">
      {[['pending', 'Pending'], ['accepted', 'Accept'], ['rejected', 'Reject']].map(([v, l]) => (
        <label key={v} className={`d-${v}`}><input type="radio" name={name} value={v} defaultChecked={value === v} disabled={disabled} /><span>{l}</span></label>
      ))}
    </div>
  )
}

export function MatchReview({ slug, fileId, distributor, a, products, saved, currency, canSave }: { slug: string; fileId: string; distributor: string; a: Analysis; products: Prod[]; saved: Saved; currency: string; canSave: boolean }) {
  const p = a.products, c = a.chemists
  const toConfirm = p.proposals
  // Biggest value first, so the few rows that carry the money come first.
  const chemTodo = c.rows.filter(r => r.status !== 'matched').sort((x, y) => y.value - x.value)
  const auto = c.rows.filter(r => r.status === 'matched')
  const pKey = (x: (typeof toConfirm)[number]) => `${x.item.code}|${x.item.name}`
  const sv = (kind: string, key: string) => saved[`${kind}|${key}`]
  const count = (kind: 'product' | 'chemist', d: string) => Object.entries(saved).filter(([k, v]) => k.startsWith(kind + '|') && v.decision === d).length
  const pDone = count('product', 'accepted') + count('product', 'rejected') + count('product', 'applied')
  // Decisions are pre-filled (see lib/statements/triage.ts): clear matches accepted, no-candidate chemists rejected, the small low-value tail parked. Only the rest need a person.
  const tri = triage(chemTodo.map(r => ({ raw: r.raw, value: r.value, candidates: r.candidates })))
  const dflt = (r: (typeof chemTodo)[number]): string => tri.decision.get(r.raw) ?? 'pending'
  const cDec = (r: (typeof chemTodo)[number]) => sv('chemist', r.raw)?.decision ?? dflt(r)
  const cDone = chemTodo.filter(r => cDec(r) !== 'pending').length
  const acceptedTotal = count('product', 'accepted') + count('chemist', 'accepted')
  const act = (mode: 'save' | 'accept_all' | 'reject_all' | 'reset' | 'apply', scope: 'product' | 'chemist' | 'all' = 'all') => reviewAction.bind(null, slug, fileId, mode, scope)

  const Bar = ({ scope, noun }: { scope: 'product' | 'chemist'; noun: string }) => canSave ? (
    <div className="savebar">
      <Submit className="btn pri" title="Saves your choices and decisions as a draft. Nothing in your master data changes, and you can come back later.">Save progress</Submit>
      <Submit className="btn" formAction={act('accept_all', scope)} title={`Marks Accept on every ${noun} in this tab that has a match chosen, including ones you rejected earlier. The other tab is not touched. Nothing in your master data changes until you press Apply.`}>Accept all suggested</Submit>
      <Submit className="btn" formAction={act('reject_all', scope)} title={`Marks Reject on every ${noun} in this tab that you have not decided yet. Ones you already accepted are left alone, and the other tab is not touched.`}>Reject all pending</Submit>
      <Submit className="btn" formAction={act('reset', scope)} title={`Clears the ${noun} choices and decisions in this tab back to Pending. The other tab and rows already applied to your master data are not touched.`}>Reset</Submit>
      <span className="sub">These buttons act on this tab only. Saved drafts are kept: come back any time.</span>
    </div>
  ) : null
  const nothing = !toConfirm.length && !chemTodo.length && !a.matchedLineCount
  return (
    <form className="card review" action={act('save')}>
      <div className="review-head">
        <div><h2>Match review</h2><p className="sub">How the app understood this statement. Percentages show how sure it is. Your choices are kept as a draft: nothing in your master data changes until you press “Apply accepted matches”, which becomes active when every product and chemist is Accepted or Rejected.</p></div>
        {canSave && !nothing && <ApplyMatches action={act('apply')}>Apply accepted matches</ApplyMatches>}
      </div>
      <p className="sub" style={{ margin: '0 0 10px' }}><b>Distributor:</b> {distributor || '—'} · <b>Chemists:</b> {c.matched} matched, {c.review} to confirm, {c.none} not in master · <b>Products:</b> {p.known} of {p.total} recognised, {toConfirm.length} to confirm</p>
      {chemTodo.length > 0 && (() => { const t = tri.stats; const pct = t.valueTotal ? Math.round(100 * t.valueHandled / t.valueTotal) : 100; return (
        <p style={{ margin: '0 0 12px', padding: '10px 14px', borderRadius: 10, background: 'var(--accent-l)', color: 'var(--accent-d)', fontSize: 13.5 }}><b>{t.total - t.needYou} of {t.total}</b> chemists to confirm are decided for you ({t.accepted} clear matches accepted, {t.noCandidate} with no candidate rejected, {t.tail} low-value ones parked), which is <b>{pct}% of their value</b>. <b>{t.needYou}</b> need a look, biggest first.</p>) })()}
      <div className="mtiles">
        <div className="mtile"><span>Products</span><b>{p.known}<small> of {p.total} recognised</small></b><div className="bar"><i style={{ width: `${share(p.known, p.total)}%` }} /></div><em>{toConfirm.length ? `${toConfirm.length} to confirm` : 'all recognised'}</em></div>
        <div className="mtile"><span>Chemists matched</span><b>{c.matched}<small> of {c.total}</small></b><div className="bar"><i style={{ width: `${share(c.matched, c.total)}%` }} /></div><em>by tax ID, name or alias</em></div>
        <div className="mtile"><span>Chemists to confirm</span><b>{c.review}<small> likely</small></b><div className="bar amber"><i style={{ width: `${share(c.review, c.total)}%` }} /></div><em>a close match was found</em></div>
        <div className="mtile"><span>Not in your master</span><b>{c.none}</b><div className="bar red"><i style={{ width: `${share(c.none, c.total)}%` }} /></div><em>no close match: add or skip</em></div>
      </div>

      {nothing ? <p className="sub">Everything on this statement was recognised. You can extract now.</p> : (
        <Tabs initial={toConfirm.length ? 0 : chemTodo.length ? 1 : 2} tabs={[
          { id: 'products', label: <>Products to confirm <span className="chip amber">{pDone}/{toConfirm.length}</span></>, content: (<div>
            {toConfirm.length === 0 ? <p className="sub">All products recognised.</p> : <>
              <p className="sub">The distributor uses its own short names. Each suggestion is based on the name and on the unit price (value ÷ quantity).</p>
              <div className="scroll"><table className="mt">
                <thead><tr><th>On the statement</th><th>Sold</th><th>Name match</th><th>Price check</th><th>Score / size</th><th>Our product</th><th>Decision</th></tr></thead>
                <tbody>
                  {toConfirm.map((x, i) => {
                    const s = sv('product', pKey(x))
                    const applied = s?.decision === 'applied'
                    const pre = s?.target ?? (x.product && (x.confidence === 'confident' || x.confidence === 'probable') ? x.product.id : '')
                    return (
                      <tr key={i} className={applied ? 'done' : ''}>
                        <td><b>{x.item.name}</b>
                          {!applied && <><input type="hidden" name={`pk_${i}`} value={pKey(x)} /><input type="hidden" name={`pn_${i}`} value={x.item.name} /><input type="hidden" name={`pc_${i}`} value={x.item.code} /></>}</td>
                        <td>{x.item.qty}<br /><small>{x.unit !== null ? `${money(x.unit, currency)} each` : 'no value printed'}</small></td>
                        <td>{x.product ? <><Pct v={x.nameScore * 100} label="How alike the names are" /><br /><small>{x.product.name}</small></> : <small>none</small>}</td>
                        <td>{x.priceDiffPct === null ? <small>can’t check</small> : <><span className={`chip ${x.priceDiffPct <= 1 ? 'green' : x.priceDiffPct <= 5 ? 'amber' : 'red'}`}>{x.priceDiffPct <= 1 ? 'agrees' : `${x.priceDiffPct}% off`}</span><br /><small>PTR {x.ptr !== null ? money(x.ptr, currency) : '—'}</small></>}</td>
                        <td>{x.score === undefined ? <small>—</small> : <>
                          <b>{x.score}</b><small>/100</small>{' '}<span className={`chip ${x.priceBand === 'strong' ? 'green' : x.priceBand === 'ok' ? 'amber' : x.priceBand === 'none' ? '' : 'red'}`}>{x.priceBand === 'strong' ? 'price strong' : x.priceBand === 'ok' ? 'price acceptable' : x.priceBand === 'review' ? 'price: review' : x.priceBand === 'exception' ? 'price exception' : 'no price'}</span><br />
                          <small>{x.pack === 'match' ? 'size matches' : x.pack === 'conflict' ? 'SIZE DIFFERS' : 'size not printed'}</small>
                          {x.alternatives && x.alternatives.length > 0 && <details><summary><small>Other candidates</small></summary>{x.alternatives.map(a => <small key={a.name} style={{ display: 'block' }}>{a.name} · {a.score}{a.priceDiffPct !== null ? ` · ${a.priceDiffPct}% off` : ''}</small>)}</details>}
                        </>}</td>
                        <td>
                          {applied ? <span className="chip green">Applied to master data</span> : <>
                            <select className="fld" name={`p_${i}`} defaultValue={pre} disabled={!canSave}>
                              <option value="">— decide later —</option>
                              {x.product && <option value={x.product.id}>★ {x.product.name} · {x.confidence}</option>}
                              {products.filter(q => q.id !== x.product?.id).map(q => <option key={q.id} value={q.id}>{q.name}</option>)}
                            </select>
                            <small className="why">{x.reason}</small></>}
                        </td>
                        <td>{applied ? '' : <Decide name={`pd_${i}`} value={s?.decision ?? 'pending'} disabled={!canSave} />}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table></div></>}<Bar scope="product" noun="product" /></div>) },
          { id: 'chemists', label: <>Chemists to confirm <span className="chip amber">{cDone}/{chemTodo.length}</span></>, content: (<div>
            {chemTodo.length === 0 ? <p className="sub">No chemists need confirming.</p> : <>
              <p className="sub">Biggest value first. A clear best match is already Accepted and a row with no candidate is already Rejected (probably not one of our chemists), so only the rows left on Pending need you. Accepting a chemist saves the printed name as an alias of it, so the same shop matches by itself next month. Nothing changes in your master data until you press Apply accepted matches.</p>
              <div className="scroll"><table className="mt">
                <thead><tr><th>On the statement</th><th>Lines / value</th><th>Best match</th><th>Chemist</th><th>Decision</th></tr></thead>
                <tbody>
                  {chemTodo.map((r, i) => {
                    const top = r.candidates[0]
                    const s = sv('chemist', r.raw)
                    const applied = s?.decision === 'applied'
                    return (
                      <tr key={i} className={applied ? 'done' : ''}>
                        <td><b>{r.raw.replace(/(?:^|\s)[A-Za-z]{0,3}\d{3,9}\s*$/, '')}</b>{!applied && <input type="hidden" name={`ck_${i}`} value={r.raw} />}{!applied && <input type="hidden" name={`cr_${i}`} value={r.raw} />}</td>
                        <td>{r.lines}<br /><small>{money(r.value, currency)}</small></td>
                        <td>{top ? <><Pct v={top.score} label={top.why} /><br /><small>{top.why}</small></> : <span className="chip red">no match</span>}</td>
                        <td>{applied ? <span className="chip green">Applied to master data</span> :
                          <select className="fld" name={`c_${i}`} defaultValue={s?.target ?? (top?.strong ? top.id : '')} disabled={!canSave}>
                            <option value="">{r.candidates.length ? '— leave for Exceptions —' : '— not one of our chemists —'}</option>
                            {r.candidates.map(k => <option key={k.id} value={k.id}>{Math.round(k.score)}% · {k.name}{k.address ? ` · ${k.address.slice(0, 40)}` : ''}</option>)}
                          </select>}</td>
                        <td>{applied ? '' : <><Decide name={`cd_${i}`} value={s?.decision ?? dflt(r)} disabled={!canSave} />{!s && tri.tail.has(r.raw) ? <small className="muted">small: parked, lines stay in Exceptions</small> : null}</>}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table></div></>}<Bar scope="chemist" noun="chemist" /></div>) },
          { id: 'matched', label: <>Matched <span className="chip green">{a.matchedLineCount}</span></>, content: (<div>
            <p className="sub"><b>Matched records ({a.matchedLineCount}).</b> Only lines where both the chemist and the product are matched, so these are the records that will be imported. Lowest product score first: check those. Anything with an unmatched chemist or product is in the other tabs.{a.matchedLineCount > a.matchedLines.length ? ` Showing the first ${a.matchedLines.length}; the rest follow the same chemists and products.` : ''}</p>
            {a.matchedLines.length === 0 ? <p className="sub">No line has both its chemist and its product matched yet.</p> : (
              <div className="scroll"><table className="mt"><thead><tr><th>Chemist on the statement</th><th>Our chemist</th><th>Product on the statement</th><th>Our product</th><th>Qty / free</th><th>Value</th><th>Unit price vs PTR</th><th>Score</th></tr></thead><tbody>{a.matchedLines.map(l => (
                <tr key={l.row}>
                  <td>{l.chemistRaw.replace(/(?:^|\s)[A-Za-z]{0,3}\d{3,9}\s*$/, '')}<br /><small>row {l.row}</small></td>
                  <td>{l.chemist}<br /><span className="chip green">{l.chemistBy ?? 'matched'}</span></td>
                  <td><b>{l.productRaw}</b></td>
                  <td>{l.product.name}{l.pack === 'conflict' ? <><br /><small>SIZE DIFFERS</small></> : null}</td>
                  <td>{l.qty}{l.free ? <small> / {l.free} free</small> : null}</td>
                  <td>{money(l.value, currency)}</td>
                  <td>{l.priceDiffPct === null ? <small>can’t check</small> : <span className={`chip ${l.priceBand === 'strong' ? 'green' : l.priceBand === 'ok' ? 'amber' : 'red'}`}>{l.priceBand === 'strong' ? 'agrees' : `${l.priceDiffPct}% off`}</span>}</td>
                  <td><b>{l.score}</b><small>/100</small></td>
                </tr>))}</tbody></table></div>)}
          </div>) },
        ]} />
      )}

    </form>
  )
}
