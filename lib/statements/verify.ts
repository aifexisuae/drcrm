/**
 * Internal cross-checks for one imported statement. Pure: the page passes the facts it already reads.
 * Each check says plainly what was compared and whether it needs a look. Nothing here changes any data.
 */
export type VState = 'ok' | 'warn' | 'info'
export type VCheck = { key: string; label: string; state: VState; detail: string }

export type Party = { name: string; value: number }
export type Compare = {
  prevTotal: number; total: number; changePct: number | null
  newChemists: number; missing: Party[]; missingCount: number; swings: { name: string; from: number; to: number }[]
}

/** What the read of the PDF said about the printed total. null = the note does not say. */
export function printedTotalResult(note: string | null | undefined): { state: 'match' | 'mismatch'; rows?: number; printed?: number } | null {
  if (!note) return null
  const bad = /rows add up to ([\d,.]+) but the statement prints a total of ([\d,.]+)/i.exec(note)
  if (bad) return { state: 'mismatch', rows: Number(bad[1].replace(/,/g, '')), printed: Number(bad[2].replace(/,/g, '')) }
  const ok = /rows add up to ([\d,.]+) and the statement prints a total of ([\d,.]+): they match/i.exec(note)
  if (ok) return { state: 'match', rows: Number(ok[1].replace(/,/g, '')), printed: Number(ok[2].replace(/,/g, '')) }
  if (/matches the (total|totals|report)|which matches the total|proved against the report's (subtotals|grand total|subtotals and grand total)/i.test(note)) return { state: 'match' }
  return null
}

const key = (id: string | null, name: string) => id ?? 'n:' + name.trim().toLowerCase()
/** Value per chemist, from ledger rows. */
export function byChemist(rows: { pharmacy_id: string | null; pharmacy_name_raw: string; value: number | string }[]): Map<string, Party> {
  const m = new Map<string, Party>()
  for (const r of rows) {
    const k = key(r.pharmacy_id, r.pharmacy_name_raw), v = Number(r.value) || 0
    const cur = m.get(k)
    if (cur) cur.value += v; else m.set(k, { name: r.pharmacy_name_raw, value: v })
  }
  return m
}

/** This statement against the same distributor's period just before it. */
export function compareWithPrevious(now: Map<string, Party>, prev: Map<string, Party>): Compare {
  const sum = (m: Map<string, Party>) => [...m.values()].reduce((t, p) => t + p.value, 0)
  const total = sum(now), prevTotal = sum(prev)
  const missingAll = [...prev].filter(([k, p]) => !now.has(k) && p.value > 0).map(([, p]) => p).sort((a, b) => b.value - a.value)
  const swings: Compare['swings'] = []
  for (const [k, p] of prev) {
    const n = now.get(k)
    if (!n || p.value <= 0 || p.value < prevTotal * 0.01) continue   // only chemists that mattered last time
    if (Math.abs(n.value - p.value) / p.value > 0.5) swings.push({ name: p.name, from: p.value, to: n.value })
  }
  swings.sort((a, b) => Math.abs(b.to - b.from) - Math.abs(a.to - a.from))
  return {
    prevTotal, total, changePct: prevTotal > 0 ? ((total - prevTotal) / prevTotal) * 100 : null,
    newChemists: [...now].filter(([k, p]) => !prev.has(k) && p.value > 0).length,
    missing: missingAll.slice(0, 5), missingCount: missingAll.length, swings: swings.slice(0, 5),
  }
}

export type VerifyInput = {
  fmt: (n: number) => string
  rowCount: number | null
  allLines: number                         // every line stored for this file, whatever its state
  heldBack: number                         // lines still waiting for a person
  ledgerLines: number                      // lines in categories A to D
  categories: Record<'commissionable' | 'no_doctor' | 'floating' | 'no_product', { lines: number; chemists: number; value: number }>
  noQuantity: number
  counts: { skipped?: number; repeated?: number; alreadyImported?: number; readNote?: string } | null
  weak: { lines: number; value: number; chemists: number; names: string[] }
  compare: Compare | null
  prevLabel: string
}

const n = (v: number) => v.toLocaleString('en-IN')
export function verifyStatement(i: VerifyInput): { checks: VCheck[]; warnings: number } {
  const c: VCheck[] = []
  // 1. Did every row read end up somewhere?
  const sorted = i.ledgerLines + i.heldBack
  c.push(i.rowCount !== null && i.allLines !== i.rowCount
    ? { key: 'count', label: 'Every row accounted for', state: 'warn', detail: `${n(i.rowCount)} rows were read but ${n(i.allLines)} are stored. Clear and extract again.` }
    : sorted !== i.allLines
      ? { key: 'count', label: 'Every row accounted for', state: 'warn', detail: `${n(i.allLines)} rows stored, but only ${n(sorted)} are in A to D or held back for review.` }
      : { key: 'count', label: 'Every row accounted for', state: 'ok', detail: `${n(i.allLines)} rows read = ${n(i.ledgerLines)} in A to D${i.heldBack ? ` + ${n(i.heldBack)} held back` : ''}.` })
  // 2. The printed total.
  const pt = printedTotalResult(i.counts?.readNote)
  c.push(!pt
    ? { key: 'total', label: 'Total printed on the statement', state: 'info', detail: 'Not recorded for this statement (no printed total was found, or it was imported before this check existed).' }
    : pt.state === 'match'
      ? { key: 'total', label: 'Total printed on the statement', state: 'ok', detail: pt.rows !== undefined ? `The rows add up to ${i.fmt(pt.rows)}. The statement prints ${i.fmt(pt.printed ?? pt.rows)}. They match.` : 'The rows were proved against the totals printed on the report.' }
      : { key: 'total', label: 'Total printed on the statement', state: 'warn', detail: `The rows add up to ${i.fmt(pt.rows ?? 0)} but the statement prints ${i.fmt(pt.printed ?? 0)}. Rows may be missing or wrong.` })
  // 3. What the import itself dropped.
  const sk = i.counts?.skipped ?? 0, rp = i.counts?.repeated ?? 0, ai = i.counts?.alreadyImported ?? 0
  c.push(sk || rp
    ? { key: 'dropped', label: 'Rows skipped or repeated', state: 'warn', detail: `${n(sk)} skipped${rp ? `, ${n(rp)} repeated inside the file` : ''}${ai ? `, ${n(ai)} already imported before` : ''}. See Exceptions.` }
    : { key: 'dropped', label: 'Rows skipped or repeated', state: 'ok', detail: ai ? `None skipped or repeated. ${n(ai)} line(s) were already imported from an earlier file and not counted twice.` : 'None skipped, none repeated.' })
  // 4. Figures present.
  c.push(i.noQuantity
    ? { key: 'qty', label: 'Quantity on every line', state: 'warn', detail: `${n(i.noQuantity)} line(s) have no quantity. Compare them with the PDF.` }
    : { key: 'qty', label: 'Quantity on every line', state: 'ok', detail: 'Every line has a quantity.' })
  // 5. A to D add up.
  const cat = i.categories, tv = cat.commissionable.value + cat.no_doctor.value + cat.floating.value + cat.no_product.value
  c.push({ key: 'abcd', label: 'A + B + C + D', state: 'info', detail: `${n(cat.commissionable.lines)} + ${n(cat.no_doctor.lines)} + ${n(cat.floating.lines)} + ${n(cat.no_product.lines)} = ${n(i.ledgerLines)} lines, value ${i.fmt(tv)}. Commissionable (A) is ${i.fmt(cat.commissionable.value)} for ${n(cat.commissionable.chemists)} chemist(s).` })
  // 6. How the commissionable chemists were found.
  c.push(i.weak.lines
    ? { key: 'weak', label: 'Commissionable chemists: how they were matched', state: 'warn', detail: `${n(i.weak.lines)} line(s), ${i.fmt(i.weak.value)}, for ${n(i.weak.chemists)} chemist(s) were linked by a similar name only. Check these first: ${i.weak.names.join(', ')}.` }
    : { key: 'weak', label: 'Commissionable chemists: how they were matched', state: 'ok', detail: 'Every commissionable line was matched by tax ID, a saved alias or a person, never by a similar name alone.' })
  // 7. Held back.
  c.push(i.heldBack
    ? { key: 'held', label: 'Lines waiting for a person', state: 'warn', detail: `${n(i.heldBack)} line(s) are in Exceptions and not counted until decided.` }
    : { key: 'held', label: 'Lines waiting for a person', state: 'ok', detail: 'None. Every line is decided.' })
  // 8. Against the period before.
  const cp = i.compare
  if (!cp) c.push({ key: 'history', label: `Against ${i.prevLabel}`, state: 'info', detail: 'No earlier statement from this distributor to compare with yet.' })
  else {
    const bits: string[] = []
    if (cp.changePct !== null) bits.push(`total ${i.fmt(cp.total)} vs ${i.fmt(cp.prevTotal)} (${cp.changePct >= 0 ? '+' : ''}${cp.changePct.toFixed(0)}%)`)
    if (cp.missingCount) bits.push(`${n(cp.missingCount)} chemist(s) from before are missing, e.g. ${cp.missing.slice(0, 3).map(m => `${m.name} (${i.fmt(m.value)})`).join(', ')}`)
    if (cp.newChemists) bits.push(`${n(cp.newChemists)} new chemist(s)`)
    if (cp.swings.length) bits.push(`big changes: ${cp.swings.slice(0, 3).map(s => `${s.name} ${i.fmt(s.from)} → ${i.fmt(s.to)}`).join('; ')}`)
    const odd = (cp.changePct !== null && Math.abs(cp.changePct) > 40) || cp.missingCount > 0 || cp.swings.length > 0
    c.push({ key: 'history', label: `Against ${i.prevLabel}`, state: odd ? 'warn' : 'ok', detail: bits.join('. ') + '.' })
  }
  return { checks: c, warnings: c.filter(x => x.state === 'warn').length }
}
