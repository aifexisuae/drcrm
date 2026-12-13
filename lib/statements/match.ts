// Pharmacy identity matching. Pure functions. Order follows the process spec:
//   1) exact name / alias   2) fuzzy name with a confidence score (the address breaks ties).
// The address is used only to separate pharmacies the name cannot tell apart (same name, or a near tie).
// Fuzzy results at or above the organisation's threshold are accepted and labelled "fuzzy"; below it a person decides.

export type Pharmacy = { id: string; registered_name: string; trading_name: string | null; tax_id: string | null; active: boolean; address?: string | null }
export type Alias = { pharmacy_id: string; normalized: string }

export const normName = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
export const normTax = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

// Words that appear in almost every pharmacy name and would make unrelated shops look alike.
const NOISE = new Set(['pharmacy', 'pharmacies', 'pharma', 'chemist', 'chemists', 'medical', 'medicals', 'drug', 'drugs', 'store', 'stores', 'shop', 'm', 's', 'ms', 'and', 'the', 'co', 'company', 'llc', 'ltd', 'pvt', 'private', 'limited', 'fze', 'trading', 'enterprises', 'enterprise', 'agency', 'agencies', 'distributors'])

function tokens(s: string): string[] {
  return normName(s).split(' ').filter(Boolean)
}
export function coreTokens(s: string): string[] {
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

// City / area names and PIN codes tell where a shop is, not which shop it is. Two different shops in one city must not look alike because of the city.
const PLACE = new Set(['mangalore', 'mangaluru', 'mangalooru', 'bangalore', 'bengaluru', 'bangaluru', 'bengalooru', 'mumbai', 'bombay', 'delhi', 'chennai', 'madras', 'hyderabad', 'pune', 'kolkata', 'calcutta', 'udupi', 'manipal', 'hubli', 'hubballi', 'dharwad', 'belgaum', 'belagavi', 'mysore', 'mysuru', 'kochi', 'cochin', 'ahmedabad', 'surat', 'goa', 'panaji', 'karnataka', 'kerala', 'maharashtra', 'india', 'dubai', 'dhabi', 'sharjah', 'ajman', 'uae'])
const isPlace = (w: string) => PLACE.has(w) || /^\d{6}$/.test(w)
/** Distinctive words of a name without place words. If nothing else is left, the place words stay (a shop named only after its town). */
function nameWords(s: string): string[] {
  const t = coreTokens(s)
  const d = t.filter(w => !isPlace(w))
  return d.length ? d : t
}

/** 0-100. Compares distinctive words only, so "Al Noor Pharmacy" and "Al Noor Medical Store" are close. */
export function similarity(a: string, b: string): number {
  const ta = nameWords(a), tb = nameWords(b)
  if (!ta.length || !tb.length) return 0
  const sorted = ratio([...ta].sort().join(' '), [...tb].sort().join(' '))
  // Share of words in the shorter name found (allowing a typo) in the longer one.
  const [small, big] = ta.length <= tb.length ? [ta, tb] : [tb, ta]
  const hit = small.filter(w => big.some(x => x === w || (w.length > 3 && ratio(w, x) >= 85))).length
  const containment = 100 * (hit / small.length) * Math.min(1, small.length / Math.max(2, big.length) + 0.5)
  return Math.round(Math.max(sorted, containment * 0.95) * 10) / 10
}

const ADDR_NOISE = new Set(['shop', 'no', 'near', 'opp', 'opposite', 'behind', 'next', 'to', 'floor', 'flr', 'building', 'bldg', 'road', 'rd', 'street', 'st', 'main', 'the', 'and', 'of', 'at', 'in', 'india', 'uae'])
const addrTokens = (s: string) => normName(s).split(' ').filter(w => w && !ADDR_NOISE.has(w))

/** 0-100. Shared locality words, plus a shared PIN / postal code, show two addresses are the same place. */
export function addressSimilarity(a: string | null | undefined, b: string | null | undefined): number {
  if (!a || !b) return 0
  const ta = addrTokens(a), tb = addrTokens(b)
  if (!ta.length || !tb.length) return 0
  const pin = (t: string[]) => t.find(w => /^\d{5,6}$/.test(w))
  const pa = pin(ta), pb = pin(tb)
  const [small, big] = ta.length <= tb.length ? [ta, tb] : [tb, ta]
  const hit = small.filter(w => big.some(x => x === w || (w.length > 3 && ratio(w, x) >= 85))).length
  let score = 100 * hit / small.length
  if (pa && pb) score = pa === pb ? Math.max(score, 90) : Math.min(score, 40)
  return Math.round(score * 10) / 10
}

/** A similar-name match below this score is not trusted on its own: a person confirms it once, and the name is then remembered as an alias. */
export const CONFIRM_BELOW = 95
/** Start of the detail text of such a review item (the item itself is kind "low_confidence"), so the app can tell it from other doubtful matches. */
export const CONFIRM_PREFIX = 'Similar name, please confirm'
export const isConfirmSimilar = (e: { kind?: string | null; detail?: string | null }) => e.kind === 'low_confidence' && String(e.detail ?? '').startsWith(CONFIRM_PREFIX)
/** A similar-name match that reached the threshold: accepted when it is very close, otherwise held for one confirmation. */
function fuzzyOutcome(pharmacyId: string, score: number): MatchResult {
  if (score >= CONFIRM_BELOW) return { status: 'matched', pharmacyId, method: 'fuzzy', confidence: score }
  return { status: 'exception', kind: 'low_confidence', suggestedPharmacyId: pharmacyId, confidence: score, detail: `${CONFIRM_PREFIX}: this name is ${score}% like a chemist in your master. Confirm once and it is remembered.` }
}

export type MatchResult =
  | { status: 'matched'; pharmacyId: string; method: 'tax_id' | 'alias' | 'fuzzy' | 'code'; confidence: number }
  | { status: 'exception'; kind: 'unmatched' | 'low_confidence' | 'conflict'; suggestedPharmacyId: string | null; confidence: number | null; detail: string }

export type DistCode = { distributor_id: string; pharmacy_id: string; distributor_code: string | null }
export const normCode = (c: string | null | undefined) => String(c ?? '').trim().toLowerCase().replace(/\s+/g, '')
/** The distributor's own chemist code is the last token of the printed chemist text, e.g. "SRI RAM MEDICALS JAYANAGAR 104522". */
export function trailingCode(raw: string): string | null {
  const m = /(?:^|\s)([A-Za-z]{0,3}\d{3,9})\s*$/.exec(raw.trim())
  return m ? normCode(m[1]) : null
}

/** The printed chemist text without the distributor's own customer code at its end: only the name is compared. */
export const withoutCode = (raw: string) => raw.replace(/(?:^|\s)[A-Za-z]{0,3}\d{3,9}\s*$/, '').trim() || raw.trim()

/** A customer code at the START of the printed chemist text, e.g. "AM5412 GANESH MEDICAL …", "55898 CANARA PHARA …" or "69SGS SRI GANESH …". It has at least one digit and is followed by the name. */
export const withoutLeadingCode = (raw: string) => raw.replace(/^\s*[A-Za-z]{0,4}\d{1,9}[A-Za-z]{0,4}\s+(?=\S)/, '').trim() || raw.trim()
/** The printed chemist text as the name alone: customer code removed at either end. The address stays (the master keeps it in the name too). */
export const nameOnly = (raw: string) => withoutLeadingCode(withoutCode(raw))
/** Exact-name lookup keys: the text as printed first, then with the leading code removed, so a name saved earlier with its code still matches. */
const nameKeys = (raw: string) => [...new Set([normName(withoutCode(raw)), normName(nameOnly(raw))])].filter(Boolean)
const exactHits = (idx: { byName: Map<string, Set<string>> }, raw: string) => {
  for (const k of nameKeys(raw)) { const h = [...(idx.byName.get(k) ?? [])]; if (h.length) return h }
  return [] as string[]
}
/** Best similarity of the printed text, as printed and with its customer code removed. Removing words can only help a real match, never hurt one. */
const bestSimilarity = (raw: string, master: string) => Math.max(similarity(raw, master), similarity(nameOnly(raw), master))

export function buildIndex(pharmacies: Pharmacy[], aliases: Alias[], codes: DistCode[] = []) {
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
  const byId = new Map(active.map(p => [p.id, p]))
  const byCode = new Map<string, Set<string>>()
  for (const c of codes) {
    const k = normCode(c.distributor_code)
    if (k && byId.has(c.pharmacy_id)) { const key = `${c.distributor_id}|${k}`; (byCode.get(key) ?? byCode.set(key, new Set()).get(key)!).add(c.pharmacy_id) }
  }
  return { active, byTax, byName, byId, byCode }
}
export type Index = ReturnType<typeof buildIndex>

/** Chooses between candidates the name cannot separate, using the address. Returns null when the address does not clearly decide. */
function pickByAddress(idx: Index, cands: { id: string; nameScore: number }[], rawAddress: string | null | undefined, threshold: number): { pharmacyId: string; confidence: number } | null {
  if (!rawAddress || cands.length < 2) return null
  const scored = cands.map(c => ({ ...c, addr: addressSimilarity(rawAddress, idx.byId.get(c.id)?.address) })).sort((x, y) => y.addr - x.addr)
  const [top, next] = scored
  if (top.addr < 60 || top.addr - next.addr < 15) return null
  const confidence = Math.round((top.nameScore * 0.6 + top.addr * 0.4) * 10) / 10
  return confidence >= threshold ? { pharmacyId: top.id, confidence } : null
}

/** The exact steps only (name or alias). No fuzzy search, so it is cheap enough to run for every chemist on a page. Null when nothing matches exactly. */
export function matchExact(idx: Index, rawName: string, rawTax: string | null, rawAddress?: string | null, distributorId?: string | null, threshold = 85): MatchResult | null {
  // Chemists are matched by name or alias only (then fuzzy name). Neither the tax ID nor the distributor's own customer code is used.
  const nameHits = exactHits(idx, rawName)
  if (nameHits.length === 1) return { status: 'matched', pharmacyId: nameHits[0], method: 'alias', confidence: 100 }
  if (nameHits.length > 1) {
    const byAddr = pickByAddress(idx, nameHits.map(id => ({ id, nameScore: 100 })), rawAddress, threshold)
    if (byAddr) return { status: 'matched', pharmacyId: byAddr.pharmacyId, method: 'fuzzy', confidence: byAddr.confidence }
    return { status: 'exception', kind: 'conflict', suggestedPharmacyId: nameHits[0], confidence: null, detail: rawAddress ? 'This name matches more than one chemist and the address does not tell them apart' : 'This name matches more than one chemist' }
  }
  return null
}

export function matchPharmacy(idx: Index, rawName: string, rawTax: string | null, threshold: number, rawAddress?: string | null, distributorId?: string | null): MatchResult {
  // Chemists are matched by name or alias only (then fuzzy name). Neither the tax ID nor the distributor's own customer code is used.
  const nameHits = exactHits(idx, rawName)
  if (nameHits.length === 1) return { status: 'matched', pharmacyId: nameHits[0], method: 'alias', confidence: 100 }
  if (nameHits.length > 1) {
    const byAddr = pickByAddress(idx, nameHits.map(id => ({ id, nameScore: 100 })), rawAddress, threshold)
    if (byAddr) return { status: 'matched', pharmacyId: byAddr.pharmacyId, method: 'fuzzy', confidence: byAddr.confidence }
    return { status: 'exception', kind: 'conflict', suggestedPharmacyId: nameHits[0], confidence: null, detail: rawAddress ? 'This name matches more than one chemist and the address does not tell them apart' : 'This name matches more than one chemist' }
  }

  const ranked = idx.active.map(p => {
    const names = [p.registered_name, p.trading_name].filter(Boolean) as string[]
    return { id: p.id, score: Math.max(...names.map(n => bestSimilarity(rawName, n))) }
  }).sort((a, b) => b.score - a.score)
  const best = ranked[0] ?? null
  const second = ranked[1]?.score ?? 0
  if (best && best.score >= threshold) {
    // A near-tie between two different pharmacies is not safe to accept automatically. The address may break the tie.
    if (second >= best.score - 3 && second >= threshold) {
      const tied = ranked.filter(r => r.score >= best.score - 3).map(r => ({ id: r.id, nameScore: r.score }))
      const byAddr = pickByAddress(idx, tied, rawAddress, threshold)
      if (byAddr) return fuzzyOutcome(byAddr.pharmacyId, byAddr.confidence)
      return { status: 'exception', kind: 'low_confidence', suggestedPharmacyId: best.id, confidence: best.score, detail: 'Two chemists match about equally well' }
    }
    return fuzzyOutcome(best.id, best.score)
  }
  if (best && best.score >= 50) return { status: 'exception', kind: 'low_confidence', suggestedPharmacyId: best.id, confidence: best.score, detail: `Closest match scored ${best.score}, below the ${threshold} threshold` }
  return { status: 'exception', kind: 'unmatched', suggestedPharmacyId: null, confidence: best?.score ?? null, detail: 'No chemist resembles this name' }
}
