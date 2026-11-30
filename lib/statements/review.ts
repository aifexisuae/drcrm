// Match review: before anything is imported, show a person what the app understood and how sure it is.
// Products are tied to the product list by name AND unit price; chemists by the distributor's code, tax ID, name and address.
// Every proposal carries a percentage and the evidence behind it. Pure functions (no framework or database imports).
import { addressSimilarity, buildIndex, coreTokens, matchExact, normName, similarity, trailingCode, type Alias, type DistCode, type Pharmacy } from './match'
import { collectUnknown, proposeAll, nameScore, type Proposal } from './product-learn'
import { scoreCandidate } from './product-score'
import { buildProductIndex, priceOn, type PriceRow, type ProductRef, type SsMap } from './stocksale'

export type Candidate = { id: string; name: string; address: string | null; score: number; why: string; /** Safe to preselect: the name is found at the start of the printed text (or the address agrees) and no other pharmacy fits as well. */ strong?: boolean }
export type ChemistRow = {
  raw: string; code: string | null; lines: number; value: number
  status: 'matched' | 'review' | 'none'; method: string | null; matchedId: string | null
  candidates: Candidate[]
}
/** A printed product the app already knew: which of our products it is, how it was recognised, and whether price and size agree. */
export type RecognisedRow = {
  code: string; name: string; qty: number; value: number; unit: number | null
  product: { id: string; code: string; name: string; pack: string | null }; by: 'code' | 'name or alias'
  ptr: number | null; priceDiffPct: number | null; priceBand: 'strong' | 'ok' | 'review' | 'exception' | 'none'; pack: 'none' | 'match' | 'conflict'; score: number
}
/** One statement line whose chemist AND product are both matched: the full record that will be imported. */
export type MatchedLine = {
  row: number; chemistRaw: string; chemist: string; chemistBy: string | null
  productRaw: string; productCode: string; product: { code: string; name: string }
  qty: number; free: number; value: number
  ptr: number | null; priceDiffPct: number | null; priceBand: RecognisedRow['priceBand']; pack: RecognisedRow['pack']; score: number
}
export type Analysis = {
  /** Lines with both sides matched. Only the first `matchedLines.length` of `matchedLineCount` are listed (worst product score first). */
  matchedLines: MatchedLine[]; matchedLineCount: number
  products: { known: number; total: number; proposals: Proposal[]; recognised: RecognisedRow[] }
  chemists: { total: number; matched: number; review: number; none: number; rows: ChemistRow[] }
}

const strip = (raw: string) => raw.replace(/(?:^|\s)[A-Za-z]{0,3}\d{3,9}\s*$/, '').trim()

const canon = (w: string) => { let x = w.replace(/centre$/, 'center'); if (x.length > 4 && x.endsWith('s')) x = x.slice(0, -1); return x }

/** How well a master pharmacy fits a printed "NAME ADDRESS CODE" string. Statements often glue the address on after the name, so a master name found
 *  at the START of the printed text counts as a strong match, which plain whole-string similarity would punish. */
export function chemistScore(raw: string, p: Pharmacy): { score: number; why: string } {
  const text = strip(raw)
  const names = [p.registered_name, p.trading_name].filter(Boolean) as string[]
  let best = 0, why = 'similar name'
  const rt = normName(text).split(' ').filter(Boolean)
  for (const n of names) {
    // A name that is only similar (not found as written) is never shown as better than 88%: generic words like "Medicals" and "Pharma" are shared by many shops.
    const s = Math.min(88, similarity(text, n))
    if (s > best) { best = s; why = 'similar name' }
    const nt = normName(n).split(' ').filter(Boolean)
    // The master name found at the START of the printed text. Spelling variants count (center/centre, medical/medicals, small typos), and a longer
    // name that fits is a better answer than a shorter one that is merely its beginning ("Balaji Medical Centre" over "Balaji Medical").
    if (nt.length >= 2 && nt.length <= rt.length) {
      let variants = 0
      const same = nt.every((w, i) => {
        if (rt[i] === w) return true
        const a = canon(rt[i]), b = canon(w)
        if (a === b) { variants++; return true }
        if (a.length >= 5 && b.length >= 5 && similarity(a, b) >= 85) { variants++; return true }
        return false
      })
      if (same) {
        const lead = 92 + Math.min(4, nt.length - 2) - 0.5 * variants + (p.address ? Math.min(6, addressSimilarity(text, p.address) / 16) : 0)
        if (lead > best) { best = lead; why = variants ? 'name found at the start (spelling variant)' : 'name found at the start' }
      }
    }
  }
  if (p.address) {
    const a = addressSimilarity(text, p.address)
    if (a >= 50 && best >= 60) { best = Math.min(100, best + a / 20); why += ' + address' }
  }
  return { score: Math.round(best * 10) / 10, why }
}

/** Pharmacies indexed by the first four letters of each distinctive word, so a printed name is only compared with shops that could plausibly be it. */
export type CandidateIndex = { all: Pharmacy[]; byKey: Map<string, Pharmacy[]> }
const keys = (s: string) => coreTokens(s).filter(w => w.length >= 3).map(w => w.slice(0, 4))
export function candidateIndex(pharmacies: Pharmacy[]): CandidateIndex {
  const byKey = new Map<string, Pharmacy[]>()
  const all = pharmacies.filter(p => p.active)
  for (const p of all) for (const k of new Set([...keys(p.registered_name), ...(p.trading_name ? keys(p.trading_name) : [])])) { const l = byKey.get(k) ?? []; l.push(p); byKey.set(k, l) }
  return { all, byKey }
}

export function chemistCandidates(source: Pharmacy[] | CandidateIndex, raw: string, k = 5): Candidate[] {
  const ix = Array.isArray(source) ? candidateIndex(source) : source
  const pool = new Set<Pharmacy>()
  for (const key of new Set(keys(strip(raw)))) for (const p of ix.byKey.get(key) ?? []) pool.add(p)
  const out = [...pool]
    .map(p => { const s = chemistScore(raw, p); return { id: p.id, name: p.registered_name, address: p.address ?? null, score: s.score, why: s.why } as Candidate })
    .filter(c => c.score >= 40)
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
  if (out[0]) out[0].strong = (out[0].why.includes('address') || out[0].why.startsWith('name found at the start')) && (out.length < 2 || out[1].score < out[0].score - 3)
  return out
}

export function analyse(o: {
  rows: unknown[][]; headerIdx: number; map: SsMap
  products: ProductRef[]; prices: PriceRow[]; periodEnd: string
  pharmacies: Pharmacy[]; aliases: Alias[]; codes: DistCode[]; distributorId: string; threshold: number
}): Analysis {
  const { rows, headerIdx, map } = o
  const pidx = buildProductIndex(o.products)
  const cell = (r: unknown[], i: number | undefined) => (i === undefined ? '' : String(r[i] ?? '').trim())
  const num = (s: string) => { const t = s.replace(/[,\s]/g, ''); const n = Number(t); return t !== '' && Number.isFinite(n) ? n : 0 }

  // products
  const known = (code: string, name: string, pack: string) => !!((code ? pidx.find(code) : null) ?? pidx.find(name, pack || null))
  const unknown = collectUnknown({ rows, headerIdx, map, known })
  const seen = new Set<string>()
  const rec = new Map<string, RecognisedRow>()
  let total = 0
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i]; if (!r) continue
    const name = cell(r, map.product); if (!name || /^(grand\s+total|sub\s*-?\s*total|total)s?\s*:?$/i.test(name)) continue
    const k = `${cell(r, map.product_code)}|${name}`.toLowerCase(); if (seen.has(k)) continue
    if (num(cell(r, map.sale_qty)) === 0) continue
    seen.add(k); total++
    const code = cell(r, map.product_code)
    const byCode = code ? pidx.find(code) : null
    const pid = byCode ?? pidx.find(name, cell(r, map.pack) || null)
    if (pid) {
      const prod = o.products.find(x => x.id === pid)
      if (prod) {
        const x = rec.get(k) ?? { code, name, qty: 0, value: 0, unit: null, product: { id: prod.id, code: prod.code, name: prod.name, pack: prod.pack }, by: byCode ? 'code' : 'name or alias', ptr: null, priceDiffPct: null, priceBand: 'none', pack: 'none', score: 0 } as RecognisedRow
        x.qty += num(cell(r, map.sale_qty)); x.value += num(cell(r, map.value)); rec.set(k, x)
      }
    }
  }
  for (const x of rec.values()) {
    x.unit = x.qty > 0 && x.value > 0 ? x.value / x.qty : null
    const pr = priceOn(o.prices, x.product.id, o.periodEnd)
    x.ptr = pr?.ptr ?? null
    const diff = x.unit !== null && pr ? Math.abs(x.unit - pr.ptr) / pr.ptr * 100 : null
    x.priceDiffPct = diff === null ? null : Math.round(diff * 10) / 10
    const sc = scoreCandidate({ nameEvidence: Math.max(nameScore(x.name, x.product.name), x.by === 'code' ? 1 : 0.97), diffPct: diff, printedPack: `${x.name}`, productPack: `${x.product.pack ?? ''} ${x.product.name}` })
    x.priceBand = sc.priceBand; x.pack = sc.pack; x.score = sc.score
  }
  const proposals = proposeAll(unknown, o.products, o.prices, o.periodEnd)

  // chemists
  const idx = buildIndex(o.pharmacies, o.aliases, o.codes)
  const cix = candidateIndex(o.pharmacies)
  const agg = new Map<string, { raw: string; lines: number; value: number }>()
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i]; if (!r) continue
    const name = cell(r, map.pharmacy_name); if (!name || /^(grand\s+total|sub\s*-?\s*total|total)s?\s*:?$/i.test(name)) continue
    const a = agg.get(name) ?? { raw: name, lines: 0, value: 0 }
    a.lines++; a.value += num(cell(r, map.value)); agg.set(name, a)
  }
  const out: ChemistRow[] = []
  let matched = 0, review = 0, none = 0
  for (const a of agg.values()) {
    const m = matchExact(idx, a.raw, null, null, o.distributorId, o.threshold)
    const code = trailingCode(a.raw)
    if (m && m.status === 'matched') { matched++; out.push({ ...a, code, status: 'matched', method: m.method, matchedId: m.pharmacyId, candidates: [] }); continue }
    const candidates = chemistCandidates(cix, a.raw)
    if (candidates.length && candidates[0].score >= 60) { review++; out.push({ ...a, code, status: 'review', method: null, matchedId: null, candidates }) }
    else { none++; out.push({ ...a, code, status: 'none', method: null, matchedId: null, candidates }) }
  }
  // Several different printed shops pointing at the same pharmacy (branches of a chain) must not all be preselected: a person tells them apart.
  const strongBy = new Map<string, number>()
  for (const r of out) if (r.candidates[0]?.strong) strongBy.set(r.candidates[0].id, (strongBy.get(r.candidates[0].id) ?? 0) + 1)
  for (const r of out) if (r.candidates[0]?.strong && (strongBy.get(r.candidates[0].id) ?? 0) > 1) r.candidates[0].strong = false
  const order = { review: 0, none: 1, matched: 2 }
  out.sort((x, y) => order[x.status] - order[y.status] || (y.candidates[0]?.score ?? 0) - (x.candidates[0]?.score ?? 0) || x.raw.localeCompare(y.raw))
  // Full records: a line is listed only when its chemist and its product are both matched.
  const chemOf = new Map(out.filter(r => r.status === 'matched').map(r => [r.raw, r]))
  const phName = new Map(o.pharmacies.map(x => [x.id, x.registered_name]))
  const all: MatchedLine[] = []
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i]; if (!r) continue
    const cname = cell(r, map.pharmacy_name), pname = cell(r, map.product)
    if (!cname || !pname || /^(grand\s+total|sub\s*-?\s*total|total)s?\s*:?$/i.test(cname)) continue
    const qty = num(cell(r, map.sale_qty)), free = num(cell(r, map.free_qty))
    if (qty === 0 && free === 0) continue
    const ch = chemOf.get(cname); if (!ch) continue
    const pcode = cell(r, map.product_code)
    const x = rec.get(`${pcode}|${pname}`.toLowerCase()); if (!x) continue
    all.push({ row: i + 1, chemistRaw: cname, chemist: phName.get(ch.matchedId ?? '') ?? cname, chemistBy: ch.method, productRaw: pname, productCode: pcode, product: { code: x.product.code, name: x.product.name }, qty, free, value: num(cell(r, map.value)), ptr: x.ptr, priceDiffPct: x.priceDiffPct, priceBand: x.priceBand, pack: x.pack, score: x.score })
  }
  all.sort((a, b) => a.score - b.score || a.row - b.row)
  return { matchedLines: all.slice(0, 300), matchedLineCount: all.length, products: { known: total - unknown.length, total, proposals, recognised: [...rec.values()].sort((a, b) => a.score - b.score) }, chemists: { total: agg.size, matched, review, none, rows: out } }
}
