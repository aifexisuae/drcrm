// Reading a statement from its page images, then proving every figure against the PDF's own text, and going back to the pages for the rows that could not be proven.
// Pure functions only (no framework or database imports), so the logic can be tested on its own.
import { parseNumber } from './parse'
import { UNIFIED_PROMPT, verifyUnified, type URow } from './unified'

const sq = (s: string) => s.toLowerCase().replace(/\s+/g, '')
const text = (v: unknown) => (v == null ? '' : String(v).trim())

export const PAGES_SYSTEM = `${UNIFIED_PROMPT}

You are given the statement as a PDF, so you can see each page as it is printed. Use the printed layout: read each column under its own heading, in the order the headings appear on that page (for example Qty, Free, Rate, Value), and take every figure from the row it is printed on. A chemist heading above a group of lines applies to every line until the next heading. If the page has no Qty, Free or Rate column for a line, leave that field null. Never work a figure out from another figure: copy what is printed. Add "page": the page number within the pages you were given.`

/** The pages to read in one call. Batches are small so a long reply is not cut off, and each batch is its own short PDF so pages are not paid for twice. */
export function pageRanges(total: number, per = 3): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = []
  for (let a = 1; a <= total; a += per) out.push({ from: a, to: Math.min(total, a + per - 1) })
  return out
}

/** A batch whose reply was cut off is read again in two smaller halves. A single page cannot be split further. */
export function halve(r: { from: number; to: number }): { from: number; to: number }[] | null {
  if (r.to <= r.from) return null
  const mid = Math.floor((r.from + r.to) / 2)
  return [{ from: r.from, to: mid }, { from: mid + 1, to: r.to }]
}

export const readPrompt = (pages: number) => `Read all ${pages} page${pages === 1 ? '' : 's'} of the attached statement and return the JSON array of sales lines as instructed. Every line printed on these pages must appear once.`

/** Qty x rate should come to the amount. When it does not, either a figure was misread or the statement prices differently, so the row is looked at again (never changed on this test alone). */
export function arithmeticDoubt(r: URow): boolean {
  const q = parseNumber(r.qty as string | number), rate = parseNumber(r.rate as string | number), amt = parseNumber(r.amount as string | number)
  if (q === null || rate === null || amt === null || q === 0) return false
  return Math.abs(Math.abs(q) * Math.abs(rate) - Math.abs(amt)) > Math.max(1, Math.abs(amt) * 0.005)
}

const looseKey = (r: URow) => `${sq(text(r.chemist))}|${sq(text(r.product))}`
const keyOf = (r: URow) => `${sq(text(r.chemist))}|${sq(text(r.product))}|${sq(text(r.invoice_ref))}|${text(r.date)}`

export const doubtPrompt = (rows: URow[]) => `These rows were read from the attached statement, but some figures could not be confirmed against the printed text. Look at the pages again. For each row, return the row exactly as it is printed (same JSON fields). If a row is not printed, or you cannot read it with certainty, leave it out. Do not guess.\n\n${JSON.stringify(rows.map(r => ({ chemist: r.chemist, product: r.product, invoice_ref: r.invoice_ref, date: r.date, qty: r.qty, free_qty: r.free_qty, rate: r.rate, amount: r.amount })))}`

export type CrossCheck = { ok: URow[]; unproven: { row: URow; fields: string[] }[]; rejected: { row: URow; why: string }[]; doubted: number; fixed: number }

/**
 * Every figure must be printed on the row's own line of the PDF text (verifyUnified). Rows that fail that test, or whose qty x rate does not match the amount, are
 * sent back to the pages once (`reask`). A corrected row replaces the original only if it now passes both tests; otherwise the original stays as it was (a row whose
 * figures could not be proven keeps only its proven fields, and a row that is not in the PDF at all is left out).
 */
export async function crossCheck(rows: URow[], proofText: string, reask: ((doubtful: URow[]) => Promise<URow[]>) | null, cap = 80): Promise<CrossCheck> {
  const v1 = verifyUnified(rows, proofText)
  const unprovenOrig = new Set(v1.unproven.map(u => u.row))
  const doubtful: URow[] = [...v1.rejected.map(r => r.row), ...v1.unproven.map(u => u.row), ...v1.ok.filter(r => !unprovenOrig.has(r) && arithmeticDoubt(r))].slice(0, cap)
  if (!doubtful.length || !reask) return { ...v1, doubted: doubtful.length, fixed: 0 }

  let corrections: URow[] = []
  try { corrections = await reask(doubtful) } catch { corrections = [] }
  const v2 = verifyUnified(corrections, proofText)
  // A correction counts only if every figure on it is printed on its line (it is the very same row object in the second pass's ok list) and qty x rate fits.
  const good = v2.ok.filter(r => corrections.includes(r) && !arithmeticDoubt(r))
  const pool = new Map<string, URow[]>()
  for (const g of good) pool.set(keyOf(g), [...(pool.get(keyOf(g)) ?? []), g])
  const replacement = new Map<URow, URow>()
  const used = new Set<URow>()
  const take = (list: URow[] | undefined) => { const g = list?.find(x => !used.has(x)); if (g) used.add(g); return g }
  for (const d of doubtful) { const g = take(pool.get(keyOf(d))); if (g) replacement.set(d, g) }
  // A misread reference or date changes the exact key; the same chemist and product still identifies the row.
  for (const d of doubtful) { if (replacement.has(d)) continue; const g = take(good.filter(x => looseKey(x) === looseKey(d))); if (g) replacement.set(d, g) }

  // Rebuild in the original order: a proven correction wins; a rejected row without one stays out; an unproven row keeps only its proven fields.
  const rejectedSet = new Set(v1.rejected.map(r => r.row))
  const lostOf = new Map(v1.unproven.map(u => [u.row, u.fields]))
  const ok: URow[] = []
  for (const r of rows) {
    const rep = replacement.get(r)
    if (rep) { ok.push(rep); continue }
    if (rejectedSet.has(r)) continue
    const lost = lostOf.get(r)
    if (lost) { const c = { ...r } as Record<string, unknown>; for (const f of lost) c[f] = null; ok.push(c as URow) } else ok.push(r)
  }
  // Rows the second look added back that were never in the first list (e.g. a rejected row that is now readable) are already covered above, since they are keyed to the row they replace.
  const unproven = v1.unproven.filter(u => !replacement.has(u.row))
  const rejected = v1.rejected.filter(r => !replacement.has(r.row))
  return { ok, unproven, rejected, doubted: doubtful.length, fixed: replacement.size }
}
