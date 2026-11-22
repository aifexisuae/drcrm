// Match review: before anything is imported, show a person what the app understood and how sure it is.
// Products are tied to the product list by name AND unit price; chemists by the distributor's code, tax ID, name and address.
// Every proposal carries a percentage and the evidence behind it. Pure functions (no framework or database imports).
import { addressSimilarity, buildIndex, coreTokens, matchExact, normName, similarity, trailingCode, type Alias, type DistCode, type Pharmacy } from './match'
import { collectUnknown, proposeAll, type Proposal } from './product-learn'
import { buildProductIndex, type PriceRow, type ProductRef, type SsMap } from './stocksale'

export type Candidate = { id: string; name: string; address: string | null; score: number; why: string; /** Safe to preselect: the name is found at the start of the printed text (or the address agrees) and no other pharmacy fits as well. */ strong?: boolean }
export type ChemistRow = {
  raw: string; code: string | null; lines: number; value: number
  status: 'matched' | 'review' | 'none'; method: string | null; matchedId: string | null
  candidates: Candidate[]
}
export type Analysis = {
  products: { known: number; total: number; proposals: Proposal[] }
  chemists: { total: number; matched: number; review: number; none: number; rows: ChemistRow[] }
}

const strip = (raw: string) => raw.replace(/(?:^|\s)[A-Za-z]{0,3}\d{3,9}\s*$/, '').trim()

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
    if (nt.length >= 2 && nt.every((w, i) => rt[i] === w)) {
      const lead = 92 + (p.address ? Math.min(6, addressSimilarity(text, p.address) / 16) : 0)
      if (lead > best) { best = lead; why = 'name found at the start' }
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
  if (out[0]) out[0].strong = (out[0].why.includes('address') || out[0].why === 'name found at the start') && (out.length < 2 || out[1].score < out[0].score - 3)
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
  let total = 0
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i]; if (!r) continue
    const name = cell(r, map.product); if (!name || /^(grand\s+total|sub\s*-?\s*total|total)s?\s*:?$/i.test(name)) continue
    const k = `${cell(r, map.product_code)}|${name}`.toLowerCase(); if (seen.has(k)) continue
    if (num(cell(r, map.sale_qty)) === 0) continue
    seen.add(k); total++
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
  return { products: { known: total - unknown.length, total, proposals }, chemists: { total: agg.size, matched, review, none, rows: out } }
}
