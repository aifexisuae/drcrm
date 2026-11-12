// Pharmacy identity matching. Pure functions. Order follows the process spec:
//   1) exact identifier (tax ID)   2) exact name / alias   3) fuzzy name with a confidence score.
// Fuzzy results at or above the organisation's threshold are accepted and labelled "fuzzy"; below it a person decides.

export type Pharmacy = { id: string; registered_name: string; trading_name: string | null; tax_id: string | null; active: boolean }
export type Alias = { pharmacy_id: string; normalized: string }

export const normName = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
export const normTax = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

// Words that appear in almost every pharmacy name and would make unrelated shops look alike.
const NOISE = new Set(['pharmacy', 'pharmacies', 'pharma', 'chemist', 'chemists', 'medical', 'medicals', 'drug', 'drugs', 'store', 'stores', 'shop', 'm', 's', 'ms', 'and', 'the', 'co', 'company', 'llc', 'ltd', 'pvt', 'private', 'limited', 'fze', 'trading', 'enterprises', 'enterprise', 'agency', 'agencies', 'distributors'])

function tokens(s: string): string[] {
  return normName(s).split(' ').filter(Boolean)
}
function coreTokens(s: string): string[] {
  const t = tokens(s).filter(w => !NOISE.has(w))
  return t.length ? t : tokens(s)
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[b.length]
}
const ratio = (a: string, b: string) => (!a && !b ? 100 : 100 * (1 - levenshtein(a, b) / Math.max(a.length, b.length)))

/** 0-100. Compares distinctive words only, so "Al Noor Pharmacy" and "Al Noor Medical Store" are close. */
export function similarity(a: string, b: string): number {
  const ta = coreTokens(a), tb = coreTokens(b)
  if (!ta.length || !tb.length) return 0
  const sorted = ratio([...ta].sort().join(' '), [...tb].sort().join(' '))
  // Share of words in the shorter name found (allowing a typo) in the longer one.
  const [small, big] = ta.length <= tb.length ? [ta, tb] : [tb, ta]
  const hit = small.filter(w => big.some(x => x === w || (w.length > 3 && ratio(w, x) >= 85))).length
  const containment = 100 * (hit / small.length) * Math.min(1, small.length / Math.max(2, big.length) + 0.5)
  return Math.round(Math.max(sorted, containment * 0.95) * 10) / 10
}

export type MatchResult =
  | { status: 'matched'; pharmacyId: string; method: 'tax_id' | 'alias' | 'fuzzy'; confidence: number }
  | { status: 'exception'; kind: 'unmatched' | 'low_confidence' | 'conflict'; suggestedPharmacyId: string | null; confidence: number | null; detail: string }

export function buildIndex(pharmacies: Pharmacy[], aliases: Alias[]) {
  const active = pharmacies.filter(p => p.active)
  const byTax = new Map<string, string[]>()
  const byName = new Map<string, Set<string>>()
  const add = (k: string, id: string) => { if (k) { (byName.get(k) ?? byName.set(k, new Set()).get(k)!).add(id) } }
  for (const p of active) {
    const t = normTax(p.tax_id)
    if (t) byTax.set(t, [...(byTax.get(t) ?? []), p.id])
    add(normName(p.registered_name), p.id)
    if (p.trading_name) add(normName(p.trading_name), p.id)
  }
  const activeIds = new Set(active.map(p => p.id))
  for (const a of aliases) if (activeIds.has(a.pharmacy_id)) add(a.normalized, a.pharmacy_id)
  return { active, byTax, byName }
}
export type Index = ReturnType<typeof buildIndex>

export function matchPharmacy(idx: Index, rawName: string, rawTax: string | null, threshold: number): MatchResult {
  const tax = normTax(rawTax)
  const name = normName(rawName)
  const taxHits = tax ? idx.byTax.get(tax) ?? [] : []
  const nameHits = [...(idx.byName.get(name) ?? [])]

  if (taxHits.length > 1) return { status: 'exception', kind: 'conflict', suggestedPharmacyId: taxHits[0], confidence: null, detail: `Tax ID ${tax} belongs to more than one pharmacy` }
  if (taxHits.length === 1) {
    if (nameHits.length === 1 && nameHits[0] !== taxHits[0])
      return { status: 'exception', kind: 'conflict', suggestedPharmacyId: taxHits[0], confidence: null, detail: 'Tax ID and name point to different pharmacies' }
    return { status: 'matched', pharmacyId: taxHits[0], method: 'tax_id', confidence: 100 }
  }
  if (nameHits.length === 1) return { status: 'matched', pharmacyId: nameHits[0], method: 'alias', confidence: 100 }
  if (nameHits.length > 1) return { status: 'exception', kind: 'conflict', suggestedPharmacyId: nameHits[0], confidence: null, detail: 'This name matches more than one pharmacy' }

  let best: { id: string; score: number } | null = null
  let second = 0
  for (const p of idx.active) {
    const names = [p.registered_name, p.trading_name].filter(Boolean) as string[]
    const score = Math.max(...names.map(n => similarity(rawName, n)))
    if (!best || score > best.score) { if (best) second = best.score; best = { id: p.id, score } } else if (score > second) second = score
  }
  if (best && best.score >= threshold) {
    // A near-tie between two different pharmacies is not safe to accept automatically.
    if (second >= best.score - 3 && second >= threshold) return { status: 'exception', kind: 'low_confidence', suggestedPharmacyId: best.id, confidence: best.score, detail: 'Two pharmacies match about equally well' }
    return { status: 'matched', pharmacyId: best.id, method: 'fuzzy', confidence: best.score }
  }
  if (best && best.score >= 50) return { status: 'exception', kind: 'low_confidence', suggestedPharmacyId: best.id, confidence: best.score, detail: `Closest match scored ${best.score}, below the ${threshold} threshold` }
  return { status: 'exception', kind: 'unmatched', suggestedPharmacyId: null, confidence: best?.score ?? null, detail: 'No pharmacy resembles this name' }
}
