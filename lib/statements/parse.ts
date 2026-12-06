import { rowFields, printedProductName } from './rowfields'
// Pure parsing helpers for distributor statements. No framework or database imports, so they can be unit tested.

export type Field =
  | 'invoice_ref' | 'txn_date' | 'pharmacy_name' | 'value' | 'doc_type'
  | 'pharmacy_tax_id' | 'sku' | 'quantity' | 'line_ref' | 'collected_value' | 'pharmacy_address'

export const REQUIRED: Field[] = ['invoice_ref', 'txn_date', 'pharmacy_name', 'value']
export const FIELD_LABEL: Record<Field, string> = {
  invoice_ref: 'Invoice / document no.', txn_date: 'Date', pharmacy_name: 'Chemist / customer name', value: 'Value',
  doc_type: 'Document type', pharmacy_tax_id: 'Chemist tax ID (GSTIN / TRN)', sku: 'Product / SKU', quantity: 'Quantity',
  line_ref: 'Line no.', collected_value: 'Collected amount', pharmacy_address: 'Chemist address',
}
export type DateOrder = 'dmy' | 'mdy' | 'ymd'
/** Column index per field. */
export type ColumnMap = Partial<Record<Field, number>>
export type SavedMap = { headers: Record<string, string>; dateOrder: DateOrder }

const SYNONYMS: Record<Field, string[]> = {
  invoice_ref: ['invoice no', 'invoice number', 'invoice', 'inv no', 'inv number', 'bill no', 'bill number', 'document no', 'document number', 'doc no', 'voucher no', 'reference', 'ref no'],
  txn_date: ['date', 'invoice date', 'bill date', 'txn date', 'transaction date', 'document date', 'doc date', 'voucher date'],
  pharmacy_name: ['pharmacy', 'pharmacy name', 'customer', 'customer name', 'party', 'party name', 'retailer', 'chemist', 'buyer', 'account name', 'ship to name', 'sold to', 'outlet', 'outlet name'],
  value: ['amount', 'net amount', 'value', 'invoice value', 'invoice amount', 'net value', 'total', 'total amount', 'taxable value', 'bill amount', 'sales value'],
  doc_type: ['type', 'doc type', 'document type', 'transaction type', 'txn type', 'voucher type', 'invoice type'],
  pharmacy_tax_id: ['gstin', 'gst no', 'gst number', 'gst', 'tax id', 'tax no', 'trn', 'vat no', 'vat number', 'customer gstin', 'party gstin'],
  sku: ['product code', 'item code', 'sku', 'material', 'material code', 'product', 'item', 'item name', 'product name'],
  quantity: ['qty', 'quantity', 'units', 'qty sold', 'billed qty'],
  line_ref: ['line', 'line no', 'line number', 'sl no', 'sr no', 'item no'],
  collected_value: ['collected', 'collection', 'collected amount', 'receipt', 'amount received', 'received', 'paid amount'],
  // Last on purpose: columns are claimed in this order, so a name column is never mistaken for an address column.
  pharmacy_address: ['address', 'customer address', 'pharmacy address', 'party address', 'ship to address', 'billing address', 'outlet address'],
}

// Distributors abbreviate: "Inv Date", "Cust Name", "Amt". Expand the common ones before comparing.
const ABBR: Record<string, string> = { inv: 'invoice', dt: 'date', amt: 'amount', cust: 'customer', txn: 'transaction', trans: 'transaction', num: 'number', nbr: 'number', desc: 'description' }

export function normHeader(s: unknown): string {
  return String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').map(w => ABBR[w] ?? w).join(' ')
}

/** Finds the header row: the first row, in the top 30, where at least 3 cells look like known column names. */
export function detectHeaderRow(rows: string[][]): number {
  const known = new Set(Object.values(SYNONYMS).flat())
  let best = -1, bestScore = 0
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const score = rows[i].filter(c => known.has(normHeader(c))).length
    if (score >= 3 && score > bestScore) { best = i; bestScore = score; if (score >= 4) break }
  }
  return best
}

export function autoMap(headers: string[]): ColumnMap {
  const map: ColumnMap = {}
  const norm = headers.map(normHeader)
  const used = new Set<number>()
  // Exact synonyms first, in priority order, then "contains" as a weaker fallback.
  for (const pass of ['exact', 'contains'] as const) {
    for (const f of Object.keys(SYNONYMS) as Field[]) {
      if (map[f] !== undefined) continue
      for (const syn of SYNONYMS[f]) {
        const idx = norm.findIndex((h, i) => !used.has(i) && h !== '' && (pass === 'exact' ? h === syn : h.includes(syn) && syn.length >= 5))
        if (idx >= 0) { map[f] = idx; used.add(idx); break }
      }
    }
  }
  return map
}

/** Re-applies a map saved for a distributor by header name, so it survives column re-ordering. */
export function mapFromSaved(headers: string[], saved: SavedMap | null | undefined): ColumnMap {
  // A distributor may have a map saved only for stock-and-sale reports ({ ss: ... }) and none for invoices: nothing to re-apply then.
  if (!saved || !saved.headers) return {}
  const norm = headers.map(normHeader)
  const map: ColumnMap = {}
  for (const [field, header] of Object.entries(saved.headers)) {
    const idx = norm.indexOf(normHeader(header))
    if (idx >= 0) map[field as Field] = idx
  }
  return map
}

export function toSavedMap(headers: string[], map: ColumnMap, dateOrder: DateOrder): SavedMap {
  const h: Record<string, string> = {}
  for (const [f, i] of Object.entries(map)) if (i !== undefined && headers[i] !== undefined) h[f] = headers[i]
  return { headers: h, dateOrder }
}

export function missingRequired(map: ColumnMap): Field[] {
  return REQUIRED.filter(f => map[f] === undefined)
}

// ---------- value parsers ----------

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 }

function iso(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null
  return dt.toISOString().slice(0, 10)
}

/** Accepts Date objects, Excel serial numbers, ISO strings, dd/mm/yyyy (or mm/dd per setting) and "05-Aug-2026". */
export function parseDate(v: unknown, order: DateOrder = 'dmy'): string | null {
  if (v === null || v === undefined || v === '') return null
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10)
  if (typeof v === 'number') {
    if (v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10)  // Excel serial
    return null
  }
  const s = String(v).trim()
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/)
  if (m) return iso(+m[1], +m[2], +m[3])
  m = s.match(/^(\d{1,2})[-/. ]([A-Za-z]{3,9})[-/. ,]*(\d{2,4})/)
  if (m) { const mo = MONTHS[m[2].toLowerCase().slice(0, m[2].toLowerCase().startsWith('sept') ? 4 : 3)]; return mo ? iso(+m[3], mo, +m[1]) : null }
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/)
  if (m) {
    const a = +m[1], b = +m[2], y = +m[3]
    if (order === 'mdy') return iso(y, a, b)
    if (order === 'ymd') return null
    return iso(y, b, a)
  }
  if (/^\d{5}$/.test(s)) return parseDate(Number(s))
  return null
}

/** "1,23,456.50", "(500.00)", "AED 1,200", "-300" → number. Returns null when there is no number. */
export function parseNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  if (typeof v === 'number') return isFinite(v) ? v : null
  let s = String(v).trim()
  if (!s) return null
  let neg = false
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1) }
  if (/cr$/i.test(s)) { neg = true; s = s.replace(/cr$/i, '') }
  s = s.replace(/dr$/i, '')
  if (s.trim().startsWith('-')) neg = !neg
  const cleaned = s.replace(/[^\d.]/g, '')
  if (!cleaned || cleaned === '.') return null
  const n = Number(cleaned)
  if (!isFinite(n)) return null
  return neg ? -n : n
}

export type DocType = 'invoice' | 'credit_note' | 'return' | 'cancellation'

export function parseDocType(v: unknown, value: number): DocType {
  const s = normHeader(v)
  if (s) {
    if (/cancel/.test(s)) return 'cancellation'
    if (/return|sales return|\bsr\b|rtn/.test(s)) return 'return'
    if (/credit|\bcn\b|cr note/.test(s)) return 'credit_note'
    if (/invoice|sale|bill|\binv\b/.test(s)) return value < 0 ? 'credit_note' : 'invoice'
  }
  return value < 0 ? 'credit_note' : 'invoice'
}

// ---------- extraction ----------

export type ExtractedLine = {
  line_no: number; doc_type: DocType; invoice_ref: string; line_ref: string; txn_date: string
  pharmacy_name_raw: string; pharmacy_tax_id_raw: string | null; pharmacy_address_raw: string | null; sku: string | null; quantity: number | null
  /** Invoices are positive. Credit notes, returns and cancellations are stored negative so totals net correctly. */
  value: number; collected_value: number | null; dedupe_key: string
  /** The product as printed, and the free quantity and rate read from the row (when the file has them). */
  product_raw?: string | null; free_quantity?: number | null; rate?: number | null
}
export type RowIssue = { row: number; reason: string }
/**
 * What happened to one data row of the file, before matching. 'line' rows feed a sales line (key = that line's dedupe key); the others never become a line.
 * amount is in the file's value basis with the sales sign convention (invoices positive, credit notes and returns negative); null = could not be read (or not a sale).
 */
export type RowDraft = {
  row: number; kind: 'line' | 'duplicate' | 'unreadable' | 'excluded'; reason: string | null; key: string | null; amount: number | null
  detail: Record<string, string | null>
}

// A whole cell that says only "Total" / "Grand Total" / "Sub-total". A pharmacy called "Total Care Pharmacy" must NOT match.
const FOOTER = /^(grand\s+total|sub\s*-?\s*total|total)s?\s*:?$/i
const clean = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim())

export function extractLines(opts: {
  rows: unknown[][]; headerIdx: number; map: ColumnMap; dateOrder: DateOrder; distributorId: string; periodStart: string; periodEnd: string
}): { lines: ExtractedLine[]; issues: RowIssue[]; duplicates: { row: number; key: string; same: boolean }[]; outOfPeriod: number; rowLog: RowDraft[] } {
  const { rows, headerIdx, map, dateOrder, distributorId, periodStart, periodEnd } = opts
  const lines: ExtractedLine[] = []
  const issues: RowIssue[] = []
  const duplicates: { row: number; key: string; same: boolean }[] = []
  const seen = new Map<string, { v: number; row: number }>()
  const rowLog: RowDraft[] = []
  let outOfPeriod = 0
  const cell = (r: unknown[], f: Field) => (map[f] === undefined ? undefined : r[map[f] as number])
  const mapped = new Set(Object.values(map))
  const otherCols: [number, string][] = (rows[headerIdx] ?? []).map((h, ci) => [ci, clean(h).slice(0, 40)] as [number, string]).filter(([ci, h]) => h && !mapped.has(ci)).slice(0, 30)
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i]
    if (!r || r.every(c => clean(c) === '')) continue
    const rowNo = i + 1
    const inv = clean(cell(r, 'invoice_ref'))
    const name = clean(cell(r, 'pharmacy_name'))
    const rawVal = cell(r, 'value')
    const detail: Record<string, string | null> = { ref: inv || null, date: clean(cell(r, 'txn_date')) || null, chemist: name || null, item: clean(cell(r, 'sku')) || null, qty: clean(cell(r, 'quantity')) || null, raw_amount: clean(rawVal) || null }
    // Every column the file has that is not one of the mapped fields is kept with the row (rate, batch, expiry, scheme ...), so nothing the distributor printed is lost.
    if (otherCols.length) for (const [ci, h] of otherCols) { const v = clean(r[ci]); if (v) detail['col:' + h] = v.slice(0, 120) }
    // Skip total / subtotal footer rows rather than reporting them as problems (they are listed as deliberately excluded).
    if (FOOTER.test(inv) || FOOTER.test(name)) { rowLog.push({ row: rowNo, kind: 'excluded', reason: 'Total row, not a sale', key: null, amount: null, detail }); continue }
    const date = parseDate(cell(r, 'txn_date'), dateOrder)
    const value = parseNumber(rawVal)
    const signedOf = () => (value === null ? null : parseDocType(cell(r, 'doc_type'), value) === 'invoice' ? Math.abs(value) : -Math.abs(value))
    const bad = (reason: string, kind: 'unreadable' | 'excluded' = 'unreadable') => { issues.push({ row: rowNo, reason }); rowLog.push({ row: rowNo, kind, reason, key: null, amount: signedOf(), detail }) }
    if (!inv) { bad('missing invoice number'); continue }
    if (!name) { bad('missing chemist name'); continue }
    if (!date) { bad(`unreadable date "${clean(cell(r, 'txn_date'))}"`); continue }
    if (value === null) { bad(`unreadable value "${clean(rawVal)}"`); continue }
    if (date < periodStart || date > periodEnd) { outOfPeriod++; bad(`date ${date} is outside the statement period`, 'excluded'); continue }
    const doc_type = parseDocType(cell(r, 'doc_type'), value)
    const signed = doc_type === 'invoice' ? Math.abs(value) : -Math.abs(value)
    const line_ref = clean(cell(r, 'line_ref')) || clean(cell(r, 'sku')) || '1'
    const key = `${distributorId}|${inv.toUpperCase()}|${line_ref.toUpperCase()}|${doc_type}`
    const prior = seen.get(key)
    const col = parseNumber(cell(r, 'collected_value'))
    const rf = rowFields(detail)
    if (prior !== undefined) {
      duplicates.push({ row: rowNo, key, same: prior.v === signed })
      rowLog.push({ row: rowNo, kind: 'duplicate', reason: `Repeats row ${prior.row} of this file (${prior.v === signed ? 'same value' : 'different value; the first one is kept'})`, key, amount: signed, detail })
      continue
    }
    seen.set(key, { v: signed, row: rowNo })
    rowLog.push({ row: rowNo, kind: 'line', reason: null, key, amount: signed, detail })
    lines.push({
      line_no: rowNo, doc_type, invoice_ref: inv, line_ref, txn_date: date, pharmacy_name_raw: name,
      pharmacy_tax_id_raw: clean(cell(r, 'pharmacy_tax_id')) || null, pharmacy_address_raw: clean(cell(r, 'pharmacy_address')) || null, sku: clean(cell(r, 'sku')) || null,
      quantity: parseNumber(cell(r, 'quantity')), value: signed, collected_value: col, dedupe_key: key,
      product_raw: printedProductName(detail) ?? (clean(cell(r, 'sku')) || null), free_quantity: rf.free_qty, rate: rf.rate,
    })
  }
  return { lines, issues, duplicates, outOfPeriod, rowLog }
}

// ---------- CSV ----------

/** Small RFC 4180 reader: quoted fields, doubled quotes, CRLF, and a delimiter guess (comma, semicolon, tab). */
export function parseCsv(text: string): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  const firstLine = text.split(/\r?\n/, 1)[0] ?? ''
  const delim = [',', ';', '\t'].map(d => [d, firstLine.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0]
  const rows: string[][] = []
  let row: string[] = [], field = '', q = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++ } else q = false } else field += ch
    } else if (ch === '"') q = true
    else if (ch === delim) { row.push(field); field = '' }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = '' }
    else field += ch
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row) }
  return rows
}
