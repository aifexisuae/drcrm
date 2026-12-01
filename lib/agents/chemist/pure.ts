// Chemist Exception agent: the comparisons, with no framework or database imports.
import { addressSimilarity, normName, similarity, withoutCode, trailingCode, normCode, type Pharmacy } from '@/lib/statements/match'

export type Mapping = { id: string; distributor_id: string; raw_norm: string; pin: string | null; pharmacy_id: string; status: 'approved' | 'rejected'; evidence: Record<string, unknown> }
export type Candidate = {
  id: string; code: string; name: string; address: string | null
  nameScore: number; addressScore: number; pinMatch: 'same' | 'different' | 'unknown'; distributorLinked: boolean; distributorCode: string | null; rejected: boolean
}

/** An Indian PIN: six digits, first not zero, not part of a longer number. Returns the first one found in any of the texts. */
export function extractPin(...texts: (string | null | undefined)[]): string | null {
  for (const t of texts) {
    const m = /(?<!\d)([1-9]\d{2})\s?(\d{3})(?!\d)/.exec(String(t ?? ''))
    if (m) return m[1] + m[2]
  }
  return null
}
export const pinsIn = (text: string | null | undefined): string[] => [...String(text ?? '').matchAll(/(?<!\d)([1-9]\d{2})\s?(\d{3})(?!\d)/g)].map(m => m[1] + m[2])

/** The key a mapping is stored under: the printed name without the distributor's own customer code. */
export const mappingKey = (raw: string) => normName(withoutCode(raw))

/** The mapping that applies to this printed name and PIN, if any. A PIN-specific mapping wins; a PIN-less one applies only when the source gave no PIN. */
export function applicableMapping(maps: Mapping[], raw: string, pin: string | null, distributorId: string): { approved: Mapping | null; rejectedIds: Set<string>; conflict: string | null } {
  const key = mappingKey(raw)
  const mine = maps.filter(m => m.distributor_id === distributorId && m.raw_norm === key)
  const rejectedIds = new Set(mine.filter(m => m.status === 'rejected' && (m.pin ?? '') === (pin ?? '')).map(m => m.pharmacy_id))
  const approved = mine.filter(m => m.status === 'approved')
  const exact = approved.find(m => (m.pin ?? '') === (pin ?? ''))
  if (exact) return { approved: exact, rejectedIds, conflict: null }
  // An approved mapping that was made for a different PIN is NOT reused: the same name can be two outlets.
  const other = approved.find(m => m.pin && pin && m.pin !== pin)
  return { approved: null, rejectedIds, conflict: other ? `An approved mapping exists for this name with PIN ${other.pin}, but this source shows PIN ${pin}. Not reused.` : null }
}

/** Rank the chemist master against what the source printed. Pure: the caller supplies the master, the distributor links and the mappings. */
export function rankCandidates(a: {
  rawName: string; pin: string | null; address?: string | null
  master: (Pharmacy & { code: string })[]
  linkedIds: Set<string>; codes: Map<string, string | null>; rejectedIds: Set<string>
}, limit = 5): Candidate[] {
  const name = withoutCode(a.rawName)
  const out: Candidate[] = []
  for (const p of a.master) {
    if (!p.active) continue
    const nameScore = Math.max(similarity(name, p.registered_name), p.trading_name ? similarity(name, p.trading_name) : 0)
    if (nameScore < 40) continue
    const pins = pinsIn(p.address)
    const pinMatch: Candidate['pinMatch'] = !a.pin || !pins.length ? 'unknown' : pins.includes(a.pin) ? 'same' : 'different'
    out.push({
      id: p.id, code: p.code, name: p.registered_name, address: p.address ?? null, nameScore,
      addressScore: addressSimilarity(a.address ?? a.rawName, p.address), pinMatch,
      distributorLinked: a.linkedIds.has(p.id), distributorCode: a.codes.get(p.id) ?? null, rejected: a.rejectedIds.has(p.id),
    })
  }
  const rank = (c: Candidate) => c.nameScore + (c.pinMatch === 'same' ? 40 : c.pinMatch === 'different' ? -60 : 0) + c.addressScore * 0.2 + (c.distributorLinked ? 5 : 0) - (c.rejected ? 200 : 0)
  return out.sort((x, y) => rank(y) - rank(x)).slice(0, limit)
}

/**
 * Is there ONE outlet the evidence points at? Only when the best candidate matches the name closely, is not contradicted by the PIN,
 * is not a rejected outlet, and every other close name is ruled out by a different PIN. Otherwise the answer is "ask".
 */
export function decisive(cands: Candidate[], pin: string | null): { ok: true; candidate: Candidate } | { ok: false; reason: string } {
  const live = cands.filter(c => !c.rejected && c.nameScore >= 85)
  if (!live.length) return { ok: false, reason: 'No outlet matches the printed name closely enough.' }
  const possible = live.filter(c => c.pinMatch !== 'different')
  if (!possible.length) return { ok: false, reason: 'Every close name has a different PIN from the source.' }
  if (possible.length === 1 && (pin ? possible[0].pinMatch === 'same' : live.length === 1)) return { ok: true, candidate: possible[0] }
  if (pin && possible.filter(c => c.pinMatch === 'same').length === 1) return { ok: true, candidate: possible.find(c => c.pinMatch === 'same')! }
  return { ok: false, reason: pin ? `${possible.length} outlets share this name and the PIN does not separate them.` : `${possible.length} outlets share this name and the source shows no PIN or address to tell them apart.` }
}
export { trailingCode, normCode }

/**
 * The PIN the source showed. The distributor's own customer code (the last token of the printed name, often six digits) looks like a PIN, so it is
 * removed first: only digits that are NOT that code count.
 */
export function pinFromSource(printedName: string, texts: string[]): string | null {
  const code = String(printedName).trim().match(/(?:^|\s)([A-Za-z]{0,3}\d{3,9})\s*$/)?.[1]
  const clean = (t: string) => (code ? t.split(code).join(' ') : t)
  return extractPin(clean(withoutCode(printedName)), ...texts.map(clean))
}
