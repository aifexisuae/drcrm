// One way to read any distributor statement with the AI, whatever its type: invoice register, item-wise invoices, customer blocks, stock-and-sale report.
// The AI proposes rows with the same few fields every time (chemist, product, quantity, free quantity, rate, amount, and an invoice reference or date when printed).
// Every row is checked against the PDF text, then the rows are turned into whichever file the rest of the pipeline reads. A missing invoice number or date
// does not stop a row: the statement's own month stands in for the date and a number is made for the line. Pure functions (no framework or database imports).
import { parseNumber } from './parse'
import { HEADER } from './pdf'
import { SS_HEADER } from './stocksale'

export type URow = {
  chemist: string; product?: string | null; pack?: string | null; qty?: number | string | null; free_qty?: number | string | null
  rate?: number | string | null; amount?: number | string | null; invoice_ref?: string | null; date?: string | null
  doc_type?: string | null; collected?: number | string | null
}
export type Shape = 'invoice' | 'product' | 'amount_only'

export const UNIFIED_PROMPT = `You convert text taken from a pharmaceutical distributor's statement (sales register, invoice list, customer-wise report or stock and sale report) into structured rows.
Return ONLY a JSON array, no commentary and no code fences. One object per line that sells something to a chemist (an invoice, a product line, a credit note or return):
{"chemist": string, "product": string|null, "pack": string|null, "qty": number|null, "free_qty": number|null, "rate": number|null, "amount": number|null, "invoice_ref": string|null, "date": "YYYY-MM-DD"|null, "doc_type": "invoice"|"credit_note"|"return"|"cancellation", "collected": number|null}
Rules: chemist is the customer the line belongs to (a heading above the lines counts); copy names, numbers and references exactly as printed; leave a field null when the statement does not print it, never invent or estimate; qty is units sold and negative for returns and credit notes; amount is the line value as a plain number without currency symbols or thousand separators; skip headers, page numbers, subtotals, customer totals and grand totals; if a row is unclear, leave it out. If nothing in the text is a sales line, return [].`

const sq = (s: string) => s.toLowerCase().replace(/\s+/g, '')
const digits = (s: string) => s.replace(/[^0-9]/g, '')
const text = (v: unknown) => (v == null ? '' : String(v).trim())

/** The numbers printed on one line of text. A number inside a word or code ("60GM", "1X10", "SLC-12") is not a number. */
function numbersIn(line: string, strip: string): number[] {
  let t = line
  if (strip) { try { t = t.replace(new RegExp(strip.trim().split(/\s+/).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*'), 'ig'), ' ') } catch { /* keep the line as it is */ } }
  const out: number[] = []
  for (const m of t.matchAll(/(?<![\w.])\(?-?\d[\d,]*(?:\.\d+)?\)?(?![\w])/g)) {
    const raw = m[0], neg = raw.startsWith('(') || raw.includes('-')
    const n = parseNumber(raw.replace(/[()]/g, ''))
    if (n !== null) out.push(neg ? -Math.abs(n) : n)
  }
  return out
}
const near = (a: number, b: number) => Math.abs(Math.abs(a) - Math.abs(b)) < 0.006

/**
 * Row-level evidence. The row's own figures (quantity, free quantity, rate, amount) must be printed together on the line of the PDF that names its product
 * (or, with no product, its invoice reference), or on the line right after it. Returns which of the given figures are not there.
 */
export function unprovenFields(r: URow, sourceLines: string[]): { missing: ('qty' | 'free_qty' | 'rate' | 'amount')[]; found: boolean } {
  const prod = text(r.product), inv = text(r.invoice_ref)
  const want: ['qty' | 'free_qty' | 'rate' | 'amount', number][] = []
  const add = (k: 'qty' | 'free_qty' | 'rate' | 'amount', v: unknown, skipZero: boolean) => { const n = parseNumber(v as string | number); if (n !== null && !(skipZero && Math.abs(n) < 0.0005)) want.push([k, n]) }
  add('qty', r.qty, true); add('free_qty', r.free_qty, true); add('rate', r.rate, true); add('amount', r.amount, false)
  if (!want.length) return { missing: [], found: true }
  const key = sq(prod || inv)
  if (!key) return { missing: want.map(w => w[0]), found: false }
  const sqLines = sourceLines.map(sq)
  const windows: number[][] = []
  for (let i = 0; i < sourceLines.length; i++) {
    const here = sqLines[i].includes(key), wrapped = !here && i + 1 < sourceLines.length && (sqLines[i] + sqLines[i + 1]).includes(key) && sqLines[i + 1].length > 0
    if (!here && !wrapped) continue
    windows.push([...numbersIn(sourceLines[i], prod), ...(i + 1 < sourceLines.length ? numbersIn(sourceLines[i + 1], prod) : [])])
  }
  if (!windows.length) return { missing: want.map(w => w[0]), found: false }
  // The window that supports the most of the row's figures is the row's own line.
  let best = want.map(w => w[0]), bestN = -1
  for (const nums of windows) {
    const miss = want.filter(([, v]) => !nums.some(n => near(n, v))).map(w => w[0])
    if (want.length - miss.length > bestN) { bestN = want.length - miss.length; best = miss }
  }
  return { missing: best, found: true }
}

/** The grand total the statement prints (the last number on a "grand total" or "net sales" line), when it has one. */
export function printedGrandTotal(source: string): number | null {
  let found: number | null = null
  for (const line of source.split(/\r?\n/)) {
    if (!/(grand\s*total|net\s*(sales|value|amount|total)|total\s*(sales|amount|value|net))/i.test(line)) continue
    const nums = numbersIn(line, '')
    if (nums.length) found = Math.abs(nums[nums.length - 1])
  }
  return found
}

/**
 * Keeps a row only if what it names really appears in the PDF text. The chemist, the product and the invoice reference must be there, and the row's own
 * figures must be printed on the row's own line. A row whose amount is not on its line is dropped. A row whose quantity, free quantity or rate is not on its line
 * keeps its proven fields and loses the unproven ones (a product-wise row without a proven quantity is dropped), and is listed in `unproven` so it can be reviewed.
 */
export function verifyUnified(rows: URow[], source: string): { ok: URow[]; rejected: { row: URow; why: string }[]; unproven: { row: URow; fields: string[] }[] } {
  const src = sq(source), srcLines = source.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  const ok: URow[] = [], rejected: { row: URow; why: string }[] = [], unproven: { row: URow; fields: string[] }[] = []
  for (const r0 of rows) {
    let r = r0
    const who = text(r.chemist), prod = text(r.product), inv = text(r.invoice_ref)
    const amt = parseNumber(r.amount as string | number), qty = parseNumber(r.qty as string | number)
    if (!who || (!prod && amt === null)) { rejected.push({ row: r, why: 'incomplete' }); continue }
    if (!src.includes(sq(who))) { rejected.push({ row: r, why: `chemist ${who} is not in the PDF text` }); continue }
    if (prod && !src.includes(sq(prod))) { rejected.push({ row: r, why: `product ${prod} is not in the PDF text` }); continue }
    if (inv && !src.includes(sq(inv))) { rejected.push({ row: r, why: `reference ${inv} is not in the PDF text` }); continue }
    if (!prod && qty === null && amt === null) { rejected.push({ row: r, why: 'incomplete' }); continue }
    const proof = unprovenFields(r, srcLines)
    if (proof.missing.includes('amount') && amt !== null && Math.abs(amt) >= 1) { rejected.push({ row: r, why: `amount ${Math.abs(amt)} is not printed on the line of ${prod || inv}` }); continue }
    const lost = proof.missing.filter(f => f !== 'amount')
    if (lost.length) {
      if (lost.includes('qty') && amt === null) { rejected.push({ row: r, why: `quantity ${qty} is not printed on the line of ${prod}` }); continue }
      r = { ...r }
      for (const f of lost) (r as Record<string, unknown>)[f] = null
      unproven.push({ row: r0, fields: lost })
    }
    ok.push(r)
  }
  return { ok, rejected, unproven }
}

/**
 * A model sometimes misreads one digit of the year (2025 for 2026). A date outside the statement period whose day and month fall inside it once the year is
 * the period's own is corrected, and counted so it can be reported. Dates that cannot be explained this way are left alone (they are skipped as out of period).
 */
export function repairYears(rows: URow[], periodStart: string, periodEnd: string): { rows: URow[]; fixed: number } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(periodStart) || !/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)) return { rows, fixed: 0 }
  let fixed = 0
  const out = rows.map(r => {
    const d = text(r.date)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || (d >= periodStart && d <= periodEnd)) return r
    for (const y of new Set([periodStart.slice(0, 4), periodEnd.slice(0, 4)])) {
      const c = y + d.slice(4)
      if (c >= periodStart && c <= periodEnd) { fixed++; return { ...r, date: c } }
    }
    return r
  })
  return { rows: out, fixed }
}

/** What the rows describe. Invoice references on most rows: invoice lines. Else products with quantities: a product-wise report. Else chemist and amount only. */
export function shapeOf(rows: URow[]): Shape {
  if (!rows.length) return 'amount_only'
  const share = (f: (r: URow) => boolean) => rows.filter(f).length / rows.length
  if (share(r => !!text(r.invoice_ref) && parseNumber(r.amount as string | number) !== null) >= 0.6) return 'invoice'
  if (share(r => !!text(r.product) && parseNumber(r.qty as string | number) !== null) >= 0.6) return 'product'
  return 'amount_only'
}

/** A short fingerprint of what a row says, the same whatever order the rows arrive in. */
export function fingerprint(r: URow): string {
  const num = (v: unknown) => { const n = parseNumber(v as string | number); return n === null ? '' : String(Math.round(n * 10000) / 10000) }
  const src = [sq(text(r.chemist)), sq(text(r.product)), num(r.qty), num(r.free_qty), num(r.rate), num(r.amount), text(r.date), text(r.doc_type).toLowerCase()].join('|')
  let h = 0x811c9dc5
  for (let i = 0; i < src.length; i++) { h ^= src.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return (h >>> 0).toString(16).padStart(8, '0')
}

const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
const isoOk = (d: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(text(d))

/** The file the rest of the pipeline reads. Invoice lines keep product, free quantity and rate as extra columns so nothing printed is lost. */
export function unifiedToCsv(rows: URow[], shape: Shape, ctx: { periodEnd: string; key: string }): { csv: string; kind: 'invoice' | 'stock_sale'; madeRefs: number; datedByMonth: number } {
  if (shape === 'product') {
    return { kind: 'stock_sale', madeRefs: 0, datedByMonth: 0, csv: [SS_HEADER.join(','), ...rows.map(r => [r.chemist, r.product, r.pack ?? '', r.qty ?? '', r.free_qty ?? ''].map(esc).join(','))].join('\r\n') + '\r\n' }
  }
  let madeRefs = 0, datedByMonth = 0
  const extras = [['Free Qty', (r: URow) => r.free_qty ?? ''], ['Rate', (r: URow) => r.rate ?? '']] as const
  const used = extras.filter(([, f]) => rows.some(r => text(f(r)) !== ''))
  // Line identity. The AI does not read a printed line reference, and the parser would fall back to the product, so two real lines of one invoice and one product
  // would collapse into one. Where an invoice repeats a product, each line gets an identity made from what it says (product, quantity, amount, rate), which does not
  // depend on the order the AI returned the rows in, so a second import of the same file adds nothing. Two lines that say exactly the same thing are both kept (numbered). A product that appears once in its invoice keeps its plain identity, so a corrected statement still replaces it.
  const docOf = (r: URow) => text(r.doc_type).toLowerCase() || 'invoice'
  const groupKey = (r: URow, inv: string) => `${inv.toLowerCase()}|${sq(text(r.product))}|${docOf(r)}`
  const refs = rows.map(r => text(r.invoice_ref))
  const made = rows.map((r, i) => (refs[i] ? refs[i] : `${ctx.key}-${fingerprint(r)}`))
  const groupSize = new Map<string, number>()
  rows.forEach((r, i) => groupSize.set(groupKey(r, made[i]), (groupSize.get(groupKey(r, made[i])) ?? 0) + 1))
  // Two lines that say exactly the same thing in one invoice are two real lines (the distributor printed it twice): the second, third ... get a number, in the order
  // they are read, so they are kept and a second import of the same file still adds nothing.
  const seenLine = new Map<string, number>()
  const lineNo = rows.map((r, i) => {
    if (!text(r.product) || (groupSize.get(groupKey(r, made[i])) ?? 0) <= 1) return ''
    const base = `${text(r.product)}~${fingerprint(r)}`, k = `${made[i].toLowerCase()}|${base}`
    const n = (seenLine.get(k) ?? 0) + 1; seenLine.set(k, n)
    return n > 1 ? `${base}#${n}` : base
  })
  const withLineNo = lineNo.some(Boolean)
  const lines = rows.map((r, i) => {
    if (!refs[i]) madeRefs++
    let date = text(r.date); if (!isoOk(date)) { date = ctx.periodEnd; datedByMonth++ }
    const amount = parseNumber(r.amount as string | number) ?? 0
    return [made[i], date, r.chemist, '', r.product ?? '', r.qty ?? '', amount, r.doc_type ?? '', r.collected ?? '', ...(withLineNo ? [lineNo[i]] : []), ...used.map(u => u[1](r))].map(esc).join(',')
  })
  return { kind: 'invoice', madeRefs, datedByMonth, csv: [[...HEADER, ...(withLineNo ? ['Line No'] : []), ...used.map(u => u[0])].join(','), ...lines].join('\r\n') + '\r\n' }
}
