// Teaching the app what a distributor calls our products. A distributor prints its own item code and a shortened name ("350032 SLC ACNE BAR");
// the product list has ours ("F0082 SLC ACNE BAR 100g"). The two are tied by an alias. Here the tie is PROPOSED from evidence a person would use:
// the name, and the unit price (value / quantity), which also tells pack sizes apart. Only a proposal where both agree, and no other product fits as well,
// is called "confident" and may be applied without a person. Everything else is shown to a person with the reason. Pure functions.
import type { ProductRef, PriceRow } from './stocksale'
import { priceOn } from './stocksale'
import { scoreCandidate, DEFAULT_SCORE_CONFIG, type ScoreConfig } from './product-score'

export type Unknown = { code: string; name: string; qty: number; value: number; lines: number; pack?: string }
export type Confidence = 'confident' | 'probable' | 'check'
export type Proposal = {
  item: Unknown; unit: number | null
  product: ProductRef | null; ptr: number | null; nameScore: number; priceDiffPct: number | null
  confidence: Confidence; reason: string
  /** 0-100 weighted score (name 45 / price 40 / pack 15) and the pack check, for the review screen. */
  score?: number; pack?: 'none' | 'match' | 'conflict'
  /** Price band against the price list, and the next-best products, so a person can see why this one won. */
  priceBand?: 'strong' | 'ok' | 'review' | 'exception' | 'none'
  alternatives?: { code: string; name: string; score: number; priceDiffPct: number | null }[]
}

export const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
function lev(a: string, b: string): number {
  if (a === b) return 0
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur }
  return prev[b.length]
}
const ratio = (a: string, b: string) => (!a && !b ? 1 : 1 - lev(a, b) / Math.max(a.length, b.length))
/** 0-1. How alike two product names are (whole string, and word by word so "N SWET POWDER" finds "N`SWET POWDER 125G"). */
export function nameScore(a: string, b: string): number {
  const x = norm(a), y = norm(b)
  if (!x || !y) return 0
  const tx = x.split(' '), ty = y.split(' ')
  const [small, big] = tx.length <= ty.length ? [tx, ty] : [ty, tx]
  const hit = small.filter(w => big.some(v => v === w || (w.length > 3 && ratio(w, v) >= 0.85))).length / small.length
  return Math.max(ratio(x, y), hit * 0.9)
}

/** Products the index does not know, with what the distributor printed for them (summed over the whole file, so the unit price is steady). */
export function collectUnknown(o: {
  rows: unknown[][]; headerIdx: number
  map: { product_code?: number; product?: number; pack?: number; sale_qty?: number; value?: number }
  known: (code: string, name: string, pack: string) => boolean
}): Unknown[] {
  const { rows, map } = o
  const cell = (r: unknown[], i: number | undefined) => (i === undefined ? '' : String(r[i] ?? '').trim())
  const num = (s: string) => { const t = s.replace(/[,\s]/g, ''); const n = Number(t); return t !== '' && Number.isFinite(n) ? n : null }
  const out = new Map<string, Unknown>()
  for (let i = o.headerIdx + 1; i < rows.length; i++) {
    const r = rows[i]
    if (!r) continue
    const code = cell(r, map.product_code), name = cell(r, map.product)
    if (!name || /^(grand\s+total|sub\s*-?\s*total|total)s?\s*:?$/i.test(name)) continue
    const qty = num(cell(r, map.sale_qty)) ?? 0
    if (qty === 0) continue
    if (o.known(code, name, cell(r, map.pack))) continue
    const k = `${norm(code)}|${norm(name)}`
    const u = out.get(k) ?? { code, name, qty: 0, value: 0, lines: 0, pack: cell(r, map.pack) }
    u.qty += qty; u.value += num(cell(r, map.value)) ?? 0; u.lines++
    out.set(k, u)
  }
  return [...out.values()]
}

const NAME_MIN = 0.55

/** 0-1 name evidence for scoring: every printed word found in our name counts as 0.97 (distributors shorten names), else the plain similarity. */
function nameEvidence(printed: string, ours: string): number {
  const ns = nameScore(printed, ours)
  const a = norm(printed).split(' ').filter(Boolean), b = norm(ours).split(' ')
  const all = a.length > 0 && a.every(w => b.some(v => v === w || (w.length > 3 && ratio(w, v) >= 0.85)))
  return all ? Math.max(ns, 0.97) : ns
}

export function propose(item: Unknown, products: ProductRef[], prices: PriceRow[], onDate: string, cfg: ScoreConfig = DEFAULT_SCORE_CONFIG): Proposal {
  const unit = item.qty > 0 && item.value > 0 ? item.value / item.qty : null
  type C = { p: ProductRef; ns: number; ptr: number | null; diff: number | null; score: number; pack: 'none' | 'match' | 'conflict'; band: string }
  const cands: C[] = []
  for (const p of products) {
    const ns = nameScore(item.name, p.name)
    if (ns < NAME_MIN) continue
    const pr = priceOn(prices, p.id, onDate)
    const diff = unit !== null && pr ? Math.abs(unit - pr.ptr) / pr.ptr * 100 : null
    const sc = scoreCandidate({ nameEvidence: nameEvidence(item.name, p.name), diffPct: diff, printedPack: `${item.pack ?? ''} ${item.name}`, productPack: `${p.pack ?? ''} ${p.name}` }, cfg)
    cands.push({ p, ns, ptr: pr?.ptr ?? null, diff, score: sc.score, pack: sc.pack, band: sc.priceBand })
  }
  // Best first: the weighted score; ties go to the closer price, then the name.
  cands.sort((a, b) => b.score - a.score || (a.diff ?? 999) - (b.diff ?? 999) || b.ns - a.ns)
  const best = cands[0]
  if (!best && unit !== null) {
    // No similar name. If exactly one product has this very price, show it as a lead for a person, nothing more.
    const same = products.map(p => ({ p, pr: priceOn(prices, p.id, onDate) })).filter(x => x.pr && Math.abs(unit - x.pr.ptr) / x.pr.ptr <= 0.005)
    if (same.length === 1) return { item, unit, product: same[0].p, ptr: same[0].pr!.ptr, nameScore: 0, priceDiffPct: 0, confidence: 'check', reason: 'Only product with exactly this unit price, but the names differ.', score: 0 }
  }
  if (!best) return { item, unit, product: null, ptr: null, nameScore: 0, priceDiffPct: null, confidence: 'check', reason: 'No product in the list has a similar name.' }
  const base = { item, unit, product: best.p, ptr: best.ptr, nameScore: Math.round(best.ns * 100) / 100, priceDiffPct: best.diff === null ? null : Math.round(best.diff * 10) / 10, score: best.score, pack: best.pack, priceBand: best.band as Proposal['priceBand'], alternatives: cands.slice(1, 4).map(c => ({ code: c.p.code, name: c.p.name, score: c.score, priceDiffPct: c.diff === null ? null : Math.round(c.diff * 10) / 10 })) }
  const runner = cands[1]
  const lead = runner ? best.score - runner.score : 100
  if (best.pack === 'conflict') return { ...base, confidence: 'check', reason: `Printed size differs from ${best.p.code} (${best.p.pack ?? best.p.name}); a person must confirm the pack.` }
  if (unit === null) return { ...base, confidence: 'check', reason: 'The statement prints no value for this product, so the price cannot confirm the match.' }
  if (best.diff === null) return { ...base, confidence: 'check', reason: 'The matching product has no price in force, so the price cannot confirm the match.' }
  if (best.band === 'exception') return { ...base, confidence: 'check', reason: `Closest name is ${best.p.code} but the unit price is ${base.priceDiffPct}% off (over ${cfg.priceReview}%).` }
  if (best.score >= cfg.suggest && lead < cfg.margin) return { ...base, confidence: 'probable', reason: `Score ${best.score}, but ${runner.p.code} ${runner.p.name} fits about as well.` }
  if (best.score >= cfg.auto && best.band === 'strong') return { ...base, confidence: 'confident', reason: `Name and unit price both agree (score ${best.score}).` }
  if (best.score >= cfg.suggest) return { ...base, confidence: 'probable', reason: best.band === 'strong' ? `Score ${best.score}; confirm the match.` : `Name agrees; the unit price is ${base.priceDiffPct}% off (a scheme or discount may explain it).` }
  if (best.diff <= 1) return { ...base, confidence: 'probable', reason: 'Price agrees exactly but the names differ.' }
  return { ...base, confidence: 'check', reason: `Closest name is ${best.p.code}; score ${best.score}, unit price ${base.priceDiffPct}% off.` }
}

export function proposeAll(items: Unknown[], products: ProductRef[], prices: PriceRow[], onDate: string, cfg: ScoreConfig = DEFAULT_SCORE_CONFIG): Proposal[] {
  return items.map(i => propose(i, products, prices, onDate, cfg))
}

/** Aliases to add for a proposal: the printed name and the distributor's code, skipping any text another product already answers to. */
export function aliasesFor(p: Proposal, products: ProductRef[]): string[] {
  if (!p.product) return []
  const taken = new Map<string, string>()
  for (const q of products) for (const t of [q.code, q.name, ...(q.pack ? [`${q.name} ${q.pack}`] : []), ...q.aliases]) taken.set(norm(t), q.id)
  return [p.item.name, p.item.code].filter(t => t && norm(t) && (!taken.has(norm(t)) || taken.get(norm(t)) === p.product!.id) && !p.product!.aliases.some(a => norm(a) === norm(t)))
}

export function describe(p: Proposal): string {
  const left = `${p.item.code ? p.item.code + ' ' : ''}${p.item.name}`
  return p.product ? `${left} → maybe ${p.product.code} ${p.product.name} (${p.reason}${p.score !== undefined ? `; match score ${p.score}/100` : ""})` : `${left} (${p.reason})`
}
