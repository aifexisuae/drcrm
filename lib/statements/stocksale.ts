// Stock-and-sale statements: per distributor and month, what each chemist bought (sale quantity) and received free, by product.
// Pure functions (no framework or database imports) so they can be unit tested. Values come from the product master, never from the file.
import { normHeader, parseNumber, type RowDraft } from './parse'
import { parseDay } from '../import/rows'

export type SsField = 'pharmacy_name' | 'product_code' | 'product' | 'pack' | 'sale_qty' | 'free_qty' | 'value' | 'pharmacy_tax_id' | 'pharmacy_address'
export type SsBasis = 'ptr' | 'nrv' | 'statement'
export const SS_REQUIRED: SsField[] = ['pharmacy_name', 'product', 'sale_qty']
/** What must be mapped for a value basis: "statement" uses the distributor's own sale value, so that column is needed too. */
export const ssRequired = (basis: SsBasis = 'ptr'): SsField[] => (basis === 'statement' ? [...SS_REQUIRED, 'value'] : SS_REQUIRED)
export const SS_LABEL: Record<SsField, string> = {
  pharmacy_name: 'Chemist / customer name', product_code: 'Product code', product: 'Product (code or name)', pack: 'Pack', sale_qty: 'Sale quantity', free_qty: 'Free quantity', value: 'Sale value (as printed by the distributor)',
  pharmacy_tax_id: 'Chemist tax ID (GSTIN / TRN)', pharmacy_address: 'Chemist address',
}
export type SsMap = Partial<Record<SsField, number>>

const SYN: Record<SsField, string[]> = {
  pharmacy_name: ['chemist', 'chemist name', 'chemist names', 'pharmacy', 'pharmacy name', 'customer', 'customer name', 'party', 'party name', 'retailer', 'outlet', 'outlet name', 'buyer'],
  product_code: ['product code', 'item code', 'code', 'sku', 'material code'],
  product: ['product', 'product name', 'product code', 'item', 'item name', 'material', 'description'],
  pack: ['pack', 'pack size', 'packing', 'size'],
  sale_qty: ['sale', 'sales', 'sale qty', 'sales qty', 'sale quantity', 'sales quantity', 'qty sold', 'sold', 'qty', 'quantity', 'units', 'billed qty'],
  free_qty: ['free', 'free qty', 'free quantity', 'bonus', 'bonus qty', 'scheme qty', 'sch qty', 'free units'],
  value: ['sale value', 'sal val', 'sales value', 'value', 'net value', 'amount', 'sale amount'],
  pharmacy_tax_id: ['gstin', 'gst no', 'gst number', 'gst', 'tax id', 'tax no', 'trn', 'vat no', 'customer gstin', 'party gstin'],
  pharmacy_address: ['address', 'customer address', 'chemist address', 'party address', 'outlet address'],
}

export function detectSsHeader(rows: string[][]): number {
  const known = new Set(Object.values(SYN).flat())
  let best = -1, bestScore = 0
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const score = rows[i].filter(c => known.has(normHeader(c))).length
    if (score >= 3 && score > bestScore) { best = i; bestScore = score; if (score >= 4) break }
  }
  return best
}

export function autoMapSs(headers: string[]): SsMap {
  const map: SsMap = {}
  const norm = headers.map(normHeader)
  const used = new Set<number>()
  for (const f of Object.keys(SYN) as SsField[]) {
    for (const syn of SYN[f]) {
      const i = norm.findIndex((h, k) => !used.has(k) && h === syn)
      if (i >= 0) { map[f] = i; used.add(i); break }
    }
  }
  // a file with only a product code column: the code is then the product
  if (map.product === undefined && map.product_code !== undefined) map.product = map.product_code
  return map
}
export const missingSs = (m: SsMap, basis: SsBasis = 'ptr') => ssRequired(basis).filter(f => m[f] === undefined)

// ---------- product index and prices ----------

export type ProductRef = { id: string; code: string; name: string; pack: string | null; aliases: string[] }
export type PriceRow = { product_id: string; valid_from: string; nrv: number; ptr: number }
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** Matches a statement's product text to the master by name, "name + pack" or an alias. Exact after normalising: a near miss is reported, never guessed. */
export function buildProductIndex(products: ProductRef[]) {
  const m = new Map<string, string>()
  const clash = new Set<string>()
  const put = (k: string, id: string) => { k = norm(k); if (!k) return; const old = m.get(k); if (old && old !== id) clash.add(k); else m.set(k, id) }
  for (const p of products) { put(p.name, p.id); if (p.pack) put(`${p.name} ${p.pack}`, p.id); for (const a of p.aliases) put(a, p.id) }
  return { find(text: string, pack?: string | null): string | null {
    for (const k of [pack ? norm(`${text} ${pack}`) : '', norm(text)]) { if (k && m.has(k) && !clash.has(k)) return m.get(k) as string }
    return null
  } }
}

/** The price version in force on a date: the latest valid_from on or before it. */
export function priceOn(prices: PriceRow[], productId: string, date: string): PriceRow | null {
  let best: PriceRow | null = null
  for (const p of prices) if (p.product_id === productId && p.valid_from <= date && (!best || p.valid_from > best.valid_from)) best = p
  return best
}

// ---------- extraction ----------

export type SsLine = {
  line_no: number; doc_type: 'invoice' | 'return'; invoice_ref: string; line_ref: string; txn_date: string
  pharmacy_name_raw: string; pharmacy_tax_id_raw: string | null; pharmacy_address_raw: string | null; sku: string | null; quantity: number | null
  value: number; collected_value: null; dedupe_key: string
  product_id: string; free_quantity: number; ptr_value: number | null; nrv_value: number | null
  /** The product as the distributor printed it, and the unit rate (value over quantity). */
  product_raw?: string | null; rate?: number | null
}
/** Stock-and-sale statements print no rate: it is the value over the quantity sold. Left empty when either is zero or negative. */
export function unitRate(qty: number, value: number | null): number | null {
  if (value === null || !(qty > 0) || !(value > 0)) return null
  return Math.round(value / qty * 10000) / 10000
}
export type SsLeftOut = Omit<SsLine, 'product_id'> & { product_id: null }
export type SsProblem = { unknown: string[]; noPrice: string[]; unknownDetail: Record<string, { rows: number; value: number }> }

const FOOTER = /^(grand\s+total|sub\s*-?\s*total|total)s?\s*:?$/i
const clean = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim())
const r2 = (x: number) => Math.round(x * 100) / 100

export function extractStockSale(o: {
  rows: unknown[][]; headerIdx: number; map: SsMap; distributorId: string; periodStart: string; periodEnd: string
  products: ProductRef[]; prices: PriceRow[]; basis: SsBasis
}): { lines: SsLine[]; leftOut: SsLeftOut[]; issues: { row: number; reason: string }[]; problem: SsProblem; rowLog: RowDraft[] } {
  const { rows, headerIdx, map, distributorId, periodEnd, products, prices, basis } = o
  const idx = buildProductIndex(products)
  const byId = new Map(products.map(p => [p.id, p]))
  const cell = (r: unknown[], f: SsField) => (map[f] === undefined ? undefined : r[map[f] as number])
  const issues: { row: number; reason: string }[] = []
  const rowLog: (Omit<RowDraft, 'key'> & { ref: string | null })[] = []   // ref = which aggregated line a row feeds; resolved to a dedupe key below
  const unknown = new Set<string>(), noPrice = new Set<string>(), unknownDetail: Record<string, { rows: number; value: number }> = {}
  type Acc = { first: number; prod: string; name: string; tax: string | null; addr: string | null; pid: string; sale: number; free: number; val: number }
  const acc = new Map<string, Acc>()
  type Lo = { first: number; prod: string; name: string; tax: string | null; addr: string | null; label: string; sale: number; free: number; val: number }
  const lo = new Map<string, Lo>()
  const period = periodEnd.slice(0, 7)
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i]
    if (!r || r.every(c => clean(c) === '')) continue
    const name = clean(cell(r, 'pharmacy_name')), prod = clean(cell(r, 'product'))
    const rawV = clean(cell(r, 'value'))
    const detail = { ref: null, date: null, chemist: name || null, item: prod || null, qty: clean(cell(r, 'sale_qty')) || null, raw_amount: rawV || null }
    const log = (kind: RowDraft['kind'], reason: string | null, ref: string | null, amount: number | null) => rowLog.push({ row: i + 1, kind, reason, ref, amount, detail })
    if (FOOTER.test(name) || FOOTER.test(prod)) { log('excluded', 'Total row, not a sale', null, null); continue }
    const sale = parseNumber(cell(r, 'sale_qty')) ?? 0, free = parseNumber(cell(r, 'free_qty')) ?? 0
    if (!name) { issues.push({ row: i + 1, reason: 'missing chemist name' }); log('unreadable', 'missing chemist name', null, parseNumber(cell(r, 'value'))); continue }
    if (!prod) { issues.push({ row: i + 1, reason: 'missing product' }); log('unreadable', 'missing product', null, parseNumber(cell(r, 'value'))); continue }
    if (sale === 0 && free === 0) { log('excluded', 'No quantity sold or given free', null, 0); continue }
    if (cell(r, 'sale_qty') !== undefined && clean(cell(r, 'sale_qty')) !== '' && parseNumber(cell(r, 'sale_qty')) === null) { issues.push({ row: i + 1, reason: `unreadable quantity "${clean(cell(r, 'sale_qty'))}"` }); log('unreadable', `unreadable quantity "${clean(cell(r, 'sale_qty'))}"`, null, null); continue }
    const pid = idx.find(prod, clean(cell(r, 'pack')) || null)   // by name only: the distributor's item codes mean nothing here
    if (!pid) { const k = prod; unknown.add(k); const u = (unknownDetail[k] ??= { rows: 0, value: 0 }); u.rows++; const pv = parseNumber(cell(r, 'value')) ?? 0; u.value += pv
      const lk = `${norm(name)}|${norm(k)}`; const l = lo.get(lk) ?? { first: i + 1, prod, name, tax: clean(cell(r, 'pharmacy_tax_id')) || null, addr: clean(cell(r, 'pharmacy_address')) || null, label: k, sale: 0, free: 0, val: 0 }; l.sale += sale; l.free += free; l.val += pv; lo.set(lk, l)
      log('line', null, 'lo:' + lk, pv)
      continue }
    // "statement" basis counts the distributor's printed value, so a price in the product list is not needed (it is still kept for the PTR / NRV columns when there is one)
    if (basis !== 'statement' && !priceOn(prices, pid, periodEnd)) { noPrice.add(byId.get(pid)?.code ?? prod); continue }
    let printed = 0
    if (basis === 'statement') {
      const pv = parseNumber(cell(r, 'value'))
      if (pv === null) { issues.push({ row: i + 1, reason: `unreadable sale value "${clean(cell(r, 'value'))}"` }); log('unreadable', `unreadable sale value "${clean(cell(r, 'value'))}"`, null, null); continue }
      printed = pv
    }
    const k = `${norm(name)}|${pid}`
    const a = acc.get(k) ?? { first: i + 1, prod, name, tax: clean(cell(r, 'pharmacy_tax_id')) || null, addr: clean(cell(r, 'pharmacy_address')) || null, pid, sale: 0, free: 0, val: 0 }
    a.sale += sale; a.free += free; a.val += printed
    acc.set(k, a)
    const pr = priceOn(prices, pid, periodEnd)
    log('line', null, 'acc:' + k, basis === 'statement' ? printed : pr ? Math.round(sale * (basis === 'nrv' ? pr.nrv : pr.ptr) * 10000) / 10000 : null)
  }
  const lines: SsLine[] = []
  const keyOf = new Map<string, string>()   // aggregated line -> its dedupe key
  for (const [k, a] of acc) {
    if (a.sale === 0 && a.free === 0 && a.val === 0) continue
    const price = priceOn(prices, a.pid, periodEnd)
    const p = byId.get(a.pid) as ProductRef
    const ptr = price ? r2(a.sale * price.ptr) : null, nrv = price ? r2(a.sale * price.nrv) : null
    keyOf.set('acc:' + k, `${distributorId}|SS-${period}|${k.split('|')[0]}|${p.code.toUpperCase()}|${(basis === 'statement' ? a.val < 0 : a.sale < 0) ? 'return' : 'invoice'}`)
    lines.push({
      line_no: a.first, doc_type: (basis === 'statement' ? a.val < 0 : a.sale < 0) ? 'return' : 'invoice', invoice_ref: `SS-${period}`, line_ref: p.code, txn_date: periodEnd,
      pharmacy_name_raw: a.name, pharmacy_tax_id_raw: a.tax, pharmacy_address_raw: a.addr, sku: p.code, quantity: a.sale,
      value: basis === 'statement' ? r2(a.val) : basis === 'nrv' ? (nrv as number) : (ptr as number), collected_value: null,
      dedupe_key: `${distributorId}|SS-${period}|${k.split('|')[0]}|${p.code.toUpperCase()}|${(basis === 'statement' ? a.val < 0 : a.sale < 0) ? 'return' : 'invoice'}`,
      product_id: a.pid, free_quantity: a.free, ptr_value: ptr, nrv_value: nrv,
      product_raw: a.prod || null, rate: unitRate(a.sale, basis === 'statement' ? a.val : basis === 'nrv' ? nrv : ptr),
    })
  }
  for (const [k] of lo) keyOf.set('lo:' + k, `${distributorId}|SS-${period}|${k.split('|')[0]}|NP:${k.split('|')[1]}`)
  const leftOut: SsLeftOut[] = [...lo].map(([k, a]) => ({
    line_no: a.first, doc_type: a.val < 0 ? 'return' : 'invoice', invoice_ref: `SS-${period}`, line_ref: a.label.slice(0, 60), txn_date: periodEnd,
    pharmacy_name_raw: a.name, pharmacy_tax_id_raw: a.tax, pharmacy_address_raw: a.addr, sku: a.label.slice(0, 120), quantity: a.sale,
    value: r2(a.val), collected_value: null, dedupe_key: `${distributorId}|SS-${period}|${k.split('|')[0]}|NP:${k.split('|')[1]}`,
    product_id: null, free_quantity: a.free, ptr_value: null, nrv_value: null,
    product_raw: a.prod || null, rate: unitRate(a.sale, a.val),
  }))
  const resolved: RowDraft[] = rowLog.map(({ ref, ...d }) => {
    if (d.kind !== 'line') return { ...d, key: null }
    const key = ref ? keyOf.get(ref) ?? null : null
    // quantities that net to zero produce no line: the rows are accounted for, not saved
    return key ? { ...d, key } : { ...d, kind: 'excluded' as const, reason: 'Quantities and values for this chemist and product net to zero', key: null }
  })
  return { lines, leftOut, issues, problem: { unknown: [...unknown], noPrice: [...noPrice], unknownDetail }, rowLog: resolved }
}

// ---------- price list import rows ----------

/** Strict date for price versions: empty means "always" (2000-01-01). */
export function priceDate(s: string): string | null { return s.trim() === '' ? '2000-01-01' : parseDay(s) }

// ---------- stock-and-sale PDFs (AI proposes rows, each row is verified against the PDF text) ----------

export const SS_HEADER = ['Chemist', 'Product', 'Pack', 'Sale Qty', 'Free Qty']
export type SsAiRow = { pharmacy_name: string; product: string; pack?: string | null; sale_qty: number | string; free_qty?: number | string | null }
export const SS_SYSTEM_PROMPT = `You convert text taken from a pharmaceutical distributor's stock and sale statement into structured rows.
Return ONLY a JSON array, no commentary and no code fences. One object per chemist and product line:
{"pharmacy_name": string, "product": string, "pack": string|null, "sale_qty": number, "free_qty": number|null}
Rules: copy names and numbers exactly as printed; never invent or estimate a number; sale_qty is units sold (negative for returns); free_qty is free units; skip headers, page numbers, subtotals and grand totals; if a row is unclear, leave it out.`

export function verifySsRows(rows: SsAiRow[], source: string): { ok: SsAiRow[]; rejected: { row: SsAiRow; why: string }[] } {
  const sq = (s: string) => s.toLowerCase().replace(/\s+/g, '')
  const src = sq(source)
  const ok: SsAiRow[] = [], rejected: { row: SsAiRow; why: string }[] = []
  for (const r of rows) {
    const name = clean(r.pharmacy_name), prod = clean(r.product), q = parseNumber(r.sale_qty)
    if (!name || !prod || q === null) { rejected.push({ row: r, why: 'incomplete' }); continue }
    if (!src.includes(sq(prod))) { rejected.push({ row: r, why: `product ${prod} is not in the PDF text` }); continue }
    if (!src.includes(sq(name))) { rejected.push({ row: r, why: `chemist ${name} is not in the PDF text` }); continue }
    ok.push(r)
  }
  return { ok, rejected }
}
const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
export const ssRowsToCsv = (rows: SsAiRow[]) =>
  [SS_HEADER.join(','), ...rows.map(r => [r.pharmacy_name, r.product, r.pack ?? '', r.sale_qty, r.free_qty ?? ''].map(esc).join(','))].join('\r\n') + '\r\n'
