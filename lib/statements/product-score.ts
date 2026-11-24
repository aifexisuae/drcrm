// Scoring a distributor's product line against our product list, from the three things a person would look at:
// the DESCRIPTION (name), the PRICE (value / quantity against the price list in force), and the PACK (strength / size printed in the name).
// Weights name 45 / price 40 / pack 15. Evidence that is not printed earns no credit. A printed pack that CONTRADICTS the product
// (30 g vs 10 g) blocks an automatic match. Pure functions; every threshold is a setting so an organization can tighten or loosen it.

export type ScoreConfig = {
  wName: number; wPrice: number; wPack: number
  /** Price bands, % difference between the statement's unit price and the price list. */
  priceStrong: number; priceOk: number; priceReview: number
  /** Score bands (0-100): auto-apply, suggest, show as candidate; below = unmatched. */
  auto: number; suggest: number; candidate: number
  /** The best must lead the runner-up by at least this many points to be applied or suggested. */
  margin: number
  /** If the statement prints no pack at all, judge on name and price only (rescaled). False = strict: the pack weight is simply lost. */
  packOptional: boolean
}
export const DEFAULT_SCORE_CONFIG: ScoreConfig = {
  wName: 45, wPrice: 40, wPack: 15,
  priceStrong: 2, priceOk: 5, priceReview: 10,
  auto: 95, suggest: 80, candidate: 60, margin: 5, packOptional: true,
}

export type Measure = { dim: 'mass' | 'volume' | 'count'; value: number }
/** Strengths and sizes found in text: "100g", "30 GM", "60ML", "1 L", "10's", "10 tabs". Mass in g, volume in ml. */
export function parseMeasures(text: string): Measure[] {
  const out: Measure[] = []
  const s = (text ?? '').toLowerCase().replace(/`/g, '')
  const re = /(\d+(?:[.,]\d+)?)\s*('?s\b|mcg|mg|gms?|grams?|g|kg|ml|ltr|l|tabs?|tablets?|caps?|capsules?|strips?|pcs|nos|units?)(?![a-z])/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) {
    const v = Number(m[1].replace(',', '.')); const u = m[2]
    if (!Number.isFinite(v) || v <= 0) continue
    if (u === 'mg') out.push({ dim: 'mass', value: v / 1000 })
    else if (u === 'mcg') out.push({ dim: 'mass', value: v / 1e6 })
    else if (u === 'kg') out.push({ dim: 'mass', value: v * 1000 })
    else if (/^(g|gm|gms|gram|grams)$/.test(u)) out.push({ dim: 'mass', value: v })
    else if (u === 'ml') out.push({ dim: 'volume', value: v })
    else if (u === 'l' || u === 'ltr') out.push({ dim: 'volume', value: v * 1000 })
    else out.push({ dim: 'count', value: v })
  }
  return out
}
const same = (a: number, b: number) => Math.abs(a - b) <= Math.max(a, b) * 0.005
/** 'none' = nothing printed to compare; 'match'; 'conflict' = same kind of measure, different value. */
export function packCompare(printed: string, product: string): 'none' | 'match' | 'conflict' {
  const a = parseMeasures(printed), b = parseMeasures(product)
  if (!a.length || !b.length) return 'none'
  let seen = false
  for (const x of a) {
    const peers = b.filter(y => y.dim === x.dim)
    if (!peers.length) continue
    if (peers.some(y => same(x.value, y.value))) seen = true
    else return 'conflict'
  }
  return seen ? 'match' : 'none'
}

/** How far the statement's unit price is from the list price, as a 0-1 credit and a band. */
export function priceCredit(diffPct: number | null, nameEvidence: number, c: ScoreConfig): { credit: number; band: 'strong' | 'ok' | 'review' | 'exception' | 'none' } {
  if (diffPct === null) return { credit: 0, band: 'none' }
  if (diffPct <= c.priceStrong) return { credit: 1, band: 'strong' }
  if (diffPct <= c.priceOk) return { credit: nameEvidence >= 0.9 ? 0.75 : 0.4, band: 'ok' }
  if (diffPct <= c.priceReview) return { credit: 0.25, band: 'review' }
  return { credit: 0, band: 'exception' }
}

export type Scored = { score: number; priceBand: 'strong' | 'ok' | 'review' | 'exception' | 'none'; pack: 'none' | 'match' | 'conflict'; parts: { name: number; price: number; pack: number } }
export function scoreCandidate(o: { nameEvidence: number; diffPct: number | null; printedPack: string; productPack: string }, c: ScoreConfig = DEFAULT_SCORE_CONFIG): Scored {
  const pack = packCompare(o.printedPack, o.productPack)
  const pc = priceCredit(o.diffPct, o.nameEvidence, c)
  const name = o.nameEvidence * c.wName, price = pc.credit * c.wPrice
  const packPts = pack === 'match' ? c.wPack : 0
  const waived = c.packOptional && pack === 'none'
  const max = c.wName + c.wPrice + (waived ? 0 : c.wPack)
  const score = Math.max(0, Math.min(100, Math.round(((name + price + packPts) / max) * 1000) / 10))
  return { score, priceBand: pc.band, pack, parts: { name: Math.round(name * 10) / 10, price: Math.round(price * 10) / 10, pack: packPts } }
}
