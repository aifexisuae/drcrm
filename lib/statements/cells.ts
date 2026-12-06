// A "cell layout" describes a PDF report whose text is placed cell by cell (columns at fixed x positions). It is the invoice-line counterpart of the
// patterns in layout.ts: written once (by a person on the mapping screen, or suggested from the header row), saved per distributor, and from then on the
// report is read by this code alone. It is only trusted when the rows PROVE themselves against the report's own printed subtotals and Grand Total.
// Pure functions (no framework or database imports) so they can be unit tested.
import { parseAmount, compilePattern } from './layout'
import { HEADER } from './pdf'
import { rsmToCsv } from './rsm'

export type Run = { x: number; y: number; s: string }
export type CellField = 'sr' | 'code' | 'product' | 'packing' | 'batch' | 'qty' | 'freeqty' | 'scheme' | 'rate' | 'value' | 'amount' | 'expiry' | 'invoice' | 'date' | 'customer'
export type CellColumn = { field: CellField; from: number; to: number }
export type CellProfile = {
  v: 2
  type: 'cells'
  name: string
  /** Every pattern must match the report's text for this layout to be tried (e.g. the report title and a column title). */
  detect: string[]
  columns: CellColumn[]
  /** A chemist heading printed on a row of its own at the left edge. Named groups: name, code?. Leave out when each line carries a customer column. */
  chemist?: { pattern: string; maxX?: number }
  /** A subtotal row's label, and the grand total row's label. */
  subtotal?: string
  grand: string
  /** Where the printed totals sit: each check compares the sum of a column with the number printed in that band, on the label's row or the row `below` it. */
  checks: { field: 'value' | 'amount'; from: number; to: number; below?: boolean }[]
  /** Which column is the sale value written to the file (before tax = 'value'). */
  valueField?: 'value' | 'amount'
}
export type CellRow = { invoice_ref: string; date: string; customer: string; chemist_code: string; code: string; product: string; packing: string; batch: string; qty: number; freeqty: string; scheme: string; rate: string; value: number; amount: number; expiry: string }
export type CellResult = { ok: true; rows: CellRow[]; chemists: number; total: number; totals: Partial<Record<'value' | 'amount', number>> } | { ok: false; reason: string }

const FIELDS: CellField[] = ['sr', 'code', 'product', 'packing', 'batch', 'qty', 'freeqty', 'scheme', 'rate', 'value', 'amount', 'expiry', 'invoice', 'date', 'customer']
const near = (a: number, b: number) => Math.abs(a - b) < 0.015
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** dd-mm-yyyy, dd/mm/yyyy, dd.mm.yyyy, yyyy-mm-dd, dd-Mon-yy(yy) → yyyy-mm-dd, or '' when it is not a date. */
export function toIsoDate(d: string): string {
  const s = d.trim()
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s)
  if (m) return ok(+m[1], +m[2], +m[3])
  m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2}|\d{4})$/.exec(s)
  if (m) return ok(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1])
  m = /^(\d{1,2})[-/. ]([A-Za-z]{3})[A-Za-z]*[-/. ](\d{2}|\d{4})$/.exec(s)
  if (m) { const mo = MONTHS.indexOf(m[2].toLowerCase()) + 1; return mo ? ok(m[3].length === 2 ? 2000 + +m[3] : +m[3], mo, +m[1]) : '' }
  return ''
}
function ok(y: number, mo: number, d: number): string {
  if (mo < 1 || mo > 12 || d < 1 || y < 2000 || y > 2100 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return ''
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** A stock-and-sale report prints no invoice number or date: product, quantity and value per chemist. A layout with neither column (but product and quantity) is read that way. */
export const isStockColumns = (cols: { field: CellField }[]) => !cols.some(c => c.field === 'invoice' || c.field === 'date') && cols.some(c => c.field === 'product') && cols.some(c => c.field === 'qty')
export const isStockProfile = (p: CellProfile) => isStockColumns(p.columns)

export function validateCellProfile(p: unknown): { ok: true; profile: CellProfile } | { ok: false; reason: string } {
  const o = p as Partial<CellProfile> | null
  if (!o || typeof o !== 'object' || o.type !== 'cells') return { ok: false, reason: 'not a cell layout' }
  if (!Array.isArray(o.detect) || !o.detect.length || o.detect.some(x => typeof x !== 'string')) return { ok: false, reason: 'the layout has no detect patterns' }
  if (!Array.isArray(o.columns) || o.columns.length < 3 || o.columns.length > 24) return { ok: false, reason: 'the layout needs between 3 and 24 columns' }
  const cols: CellColumn[] = []
  for (const c of o.columns) {
    if (!c || !FIELDS.includes(c.field) || !isFinite(c.from) || !isFinite(c.to) || c.to <= c.from) return { ok: false, reason: 'a column is not valid' }
    cols.push({ field: c.field, from: c.from, to: c.to })
  }
  const stock = isStockColumns(cols)
  for (const need of (stock ? ['product', 'qty', 'value'] : ['invoice', 'date', 'value']) as CellField[]) if (!cols.some(c => c.field === need)) return { ok: false, reason: `no column is mapped to ${need}` }
  if (!o.chemist && !cols.some(c => c.field === 'customer')) return { ok: false, reason: 'map a customer column or give a chemist heading pattern' }
  if (typeof o.grand !== 'string' || !o.grand.trim()) return { ok: false, reason: 'the layout has no Grand Total label' }
  if (!Array.isArray(o.checks) || !o.checks.length) return { ok: false, reason: 'the layout has no total to prove against' }
  const checks = o.checks.map(c => ({ field: c?.field, from: Number(c?.from), to: Number(c?.to), below: !!c?.below }))
  if (checks.some(c => (c.field !== 'value' && c.field !== 'amount') || !isFinite(c.from) || !isFinite(c.to) || c.to <= c.from || !cols.some(x => x.field === c.field))) return { ok: false, reason: 'a total check is not valid' }
  try {
    o.detect.forEach((s, i) => compilePattern(s, `detect ${i + 1}`))
    if (o.chemist) { const re = compilePattern(o.chemist.pattern, 'chemist'); if (!/\(\?<name>/.test(re.source)) return { ok: false, reason: 'the chemist pattern has no group named name' } }
    if (o.subtotal) compilePattern(o.subtotal, 'subtotal')
    compilePattern(o.grand, 'grand')
  } catch (e) { return { ok: false, reason: (e as Error).message } }
  return {
    ok: true, profile: {
      v: 2, type: 'cells', name: String(o.name ?? 'Statement layout').slice(0, 80), detect: o.detect, columns: cols,
      ...(o.chemist ? { chemist: { pattern: o.chemist.pattern, maxX: isFinite(Number(o.chemist.maxX)) ? Number(o.chemist.maxX) : 20 } } : {}),
      ...(o.subtotal ? { subtotal: o.subtotal } : {}), grand: o.grand,
      checks: checks as CellProfile['checks'], valueField: o.valueField === 'amount' ? 'amount' : 'value',
    },
  }
}

/** A total printed inside its label ("Net value of statement: 420,409.43" drawn as one piece of text): the number at the end. */
export function amountIn(s: string): number | null {
  if (!/[A-Za-z]/.test(s)) return parseAmount(s)
  const m = /(-?\(?[\d,]+\.\d{1,2}\)?)\s*$/.exec(s.trim())
  return m ? parseAmount(m[1]) : null
}

export function matchesProfile(text: string, p: CellProfile): boolean {
  try { return p.detect.every(d => compilePattern(d, 'detect').test(text)) } catch { return false }
}

/** Reads every page with the layout and proves the result. pages: the text runs of each page with their position. */
export function runCellProfile(pages: Run[][], p: CellProfile): CellResult {
  const band = (x: number) => p.columns.find(c => x >= c.from && x < c.to)?.field
  const stock = isStockProfile(p)
  const subRe = p.subtotal ? compilePattern(p.subtotal, 'subtotal') : null
  const grandRe = compilePattern(p.grand, 'grand')
  const chemRe = p.chemist ? compilePattern(p.chemist.pattern, 'chemist') : null
  const rows: CellRow[] = []
  let customer = '', code = '', chemists = 0
  const sum = { value: 0, amount: 0 }, block = { value: 0, amount: 0 }
  let grand: Partial<Record<'value' | 'amount', number>> | null = null
  const printed = (cells: Run[], below: Run[], c: CellProfile['checks'][number]) =>
    ((inBand: Run[]) => (/\bnet\b/i.test(inBand.map(r => r.s).join(' ')) ? [...inBand].reverse() : inBand).map(r => amountIn(r.s)).find(n => n !== null) ?? null)((c.below ? below : cells).filter(r => r.x >= c.from && r.x < c.to))

  for (const runs of pages) {
    const byY = new Map<number, Run[]>()
    for (const r of runs) { const k = Math.round(r.y * 10) / 10; byY.set(k, [...(byY.get(k) ?? []), r]) }
    const ys = [...byY.keys()].sort((a, b) => b - a)
    for (const y of ys) {
      const cells = (byY.get(y) ?? []).sort((a, b) => a.x - b.x)
      const text = cells.map(c => c.s).join(' ').trim()
      const belowY = ys.find(k => k < y && y - k <= 2.5)
      const below = belowY === undefined ? [] : (byY.get(belowY) ?? [])
      const isGrand = grandRe.test(text), isSub = !isGrand && !!subRe && subRe.test(text)
      if (isGrand || isSub) {
        const got: Partial<Record<'value' | 'amount', number>> = {}
        for (const c of p.checks) { const n = printed(cells, below, c); if (n === null) return { ok: false, reason: `the ${isGrand ? 'Grand Total' : 'subtotal'} could not be read` }; got[c.field] = n }
        if (isGrand) { grand = got; continue }
        for (const c of p.checks) if (!near(block[c.field], got[c.field] ?? NaN)) return { ok: false, reason: `the lines for ${customer || 'a chemist'} add to ${block[c.field].toFixed(2)} but the report prints ${(got[c.field] ?? 0).toFixed(2)}` }
        block.value = 0; block.amount = 0
        continue
      }
      if (chemRe && p.chemist && cells.length === 1 && cells[0].x < (p.chemist.maxX ?? 20)) {
        const m = chemRe.exec(text)
        if (m?.groups) { code = (m.groups.code ?? '').trim(); customer = m.groups.name.trim(); chemists++; block.value = 0; block.amount = 0 }
        continue
      }
      const col = (f: CellField) => cells.filter(c => band(c.x) === f).map(c => c.s).join(' ').replace(/\s+/g, ' ').trim()
      const inv = col('invoice'), date = toIsoDate(col('date')), value = parseAmount(col('value'))
      if (stock) { if (!col('product') || value === null || parseAmount(col('qty')) === null) continue }  // stock and sale: a line is a product with a quantity and a value
      else if (!inv || !date || value === null) continue  // titles, column headings and page furniture; a genuine line lost here fails the proof below
      const amount = parseAmount(col('amount')) ?? value, qty = parseAmount(col('qty')) ?? 0
      const who = col('customer') || customer
      if (!who) return { ok: false, reason: stock ? `a line for ${col('product')} has no chemist` : `a line for invoice ${inv} has no chemist above it` }
      rows.push({ invoice_ref: inv, date, customer: who, chemist_code: code, code: col('code'), product: col('product'), packing: col('packing'), batch: col('batch'), qty, freeqty: col('freeqty'), scheme: col('scheme'), rate: col('rate'), value, amount, expiry: col('expiry') })
      sum.value += value; sum.amount += amount; block.value += value; block.amount += amount
    }
  }
  if (!rows.length) return { ok: false, reason: 'no invoice lines found' }
  if (!grand) return { ok: false, reason: 'the Grand Total line was not found' }
  for (const c of p.checks) if (!near(sum[c.field], grand[c.field] ?? NaN)) return { ok: false, reason: `the lines add to ${sum[c.field].toFixed(2)} but the Grand Total is ${(grand[c.field] ?? 0).toFixed(2)}` }
  const field = p.valueField ?? 'value'
  return { ok: true, rows, chemists, total: sum[field], totals: { value: sum.value, amount: sum.amount } }
}

/** The same rows for a stock-and-sale report: chemist, product, sale and free quantity, and the printed sale value. */
export function cellRowsToStockCsv(rows: CellRow[]): string {
  return rsmToCsv(rows.map(r => ({ chemist: r.customer, chemist_code: r.chemist_code, product_code: r.code, product: r.product, sale_qty: r.qty, free_qty: parseAmount(r.freeqty) ?? 0, value: r.value })))
}

const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
/** The standard invoice layout the rest of the pipeline reads (the item column holds the product code, or the product name when the report prints no code, so the Sales ledger can show it), followed by every other column the report prints (only those that have values), so nothing in the PDF is lost.
 *  The chemist code is appended to the name so look-alike chemists stay apart. */
export function cellRowsToCsv(rows: CellRow[], field: 'value' | 'amount' = 'value'): string {
  const other = field === 'value' ? 'amount' : 'value'
  const extras: [string, (r: CellRow) => string][] = [
    ['Product Name', r => r.product], ['Packing', r => r.packing], ['Batch No', r => r.batch], ['Free Qty', r => r.freeqty], ['Scheme %', r => r.scheme], ['Rate', r => r.rate],
    ['Expiry Date', r => r.expiry], [field === 'value' ? 'Amount incl. tax' : 'Value before tax', r => (r[other] !== r[field] ? r[other].toFixed(2) : '')],
  ]
  // The same product can sit on one invoice more than once (different batches, or a free-goods line). A line number made from product + batch keeps them apart, and a counter
  // separates exact repeats, so no printed line is mistaken for a duplicate and dropped.
  const seen = new Map<string, number>()
  const lineNo = new Map<CellRow, string>()
  for (const r of rows) {
    const base = [r.code, r.batch].filter(Boolean).join('-') || 'L'
    const k = r.invoice_ref + '|' + base
    const n = (seen.get(k) ?? 0) + 1
    seen.set(k, n)
    lineNo.set(r, n === 1 ? base : `${base}-${n}`)
  }
  extras.unshift(['Line No', r => lineNo.get(r) ?? ''])
  const used = extras.filter(([, f]) => rows.some(r => f(r) !== ''))
  return [[...HEADER, ...used.map(u => u[0])].join(','), ...rows.map(r => [r.invoice_ref, r.date, `${r.customer}${r.chemist_code ? ' ' + r.chemist_code : ''}`, '', r.code || r.product, r.qty, r[field].toFixed(2), '', '', ...used.map(u => u[1](r))].map(esc).join(','))].join('\r\n') + '\r\n'
}

/** Suggests column bands from the report's column-title row, to pre-fill the mapping screen. Bands run from the title's left edge to the next title's. */
export function suggestColumns(runs: Run[]): { y: number; titles: { text: string; x: number; field: CellField | null }[] } | null {
  const hints: [CellField, RegExp][] = [['invoice', /^(invoice|inv\.?|bill|doc|vch|voucher)\s*(no|number)?\.?$/i], ['date', /^((inv(oice)?|bill|vch|voucher|doc)\.?\s*)?date$/i], ['qty', /^((sale|sales)\s*)?(qty\.?|quantity)$/i], ['value', /(item|net|taxable)\s*(value|amt|amount)|^((sale|sales)\s*)?value$/i], ['amount', /^(total\s*|gross\s*|bill\s*)?(amount|value|amt)\.?\s*(\(.*\))?$/i], ['code', /^(item\s*)?code$/i], ['product', /^(product|item)(\s*name)?$/i], ['batch', /^batch/i], ['expiry', /^exp/i], ['customer', /^(customer|party|chemist|pharmacy|particulars)(\s*name)?(\s*\(.*\))?$/i], ['sr', /^(sr|sl|s\.?\s*no)\.?$/i], ['freeqty', /^(free|bonus)(\s*(qty|quantity))?\.?$/i], ['rate', /^(rate|ptr|price)$/i], ['scheme', /^sch(eme)?\s*%?\.?$/i], ['packing', /^pack(ing)?$/i]]
  const byY = new Map<number, Run[]>()
  for (const r of runs) { const k = Math.round(r.y * 10) / 10; byY.set(k, [...(byY.get(k) ?? []), r]) }
  let best: { y: number; titles: { text: string; x: number; field: CellField | null }[]; hit: number } | null = null
  for (const [y, rs] of byY) {
    const titles = rs.sort((a, b) => a.x - b.x).map(r => ({ text: r.s.trim(), x: r.x, field: hints.find(h => h[1].test(r.s.trim()))?.[0] ?? null }))
    const hit = new Set(titles.map(t => t.field).filter(Boolean)).size
    if (hit >= 3 && (!best || hit > best.hit)) best = { y, titles, hit }
  }
  // A report with a single money column (just "Amount") is read as the value: the layout needs a value column, and there is nothing else it could be.
  if (best && !best.titles.some(t => t.field === 'value')) { const am = best.titles.filter(t => t.field === 'amount'); if (am.length === 1) am[0].field = 'value' }
  return best ? { y: best.y, titles: best.titles } : null
}
