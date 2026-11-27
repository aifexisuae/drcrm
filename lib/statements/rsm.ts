// Direct reader for the "Companywise Customerwise Report" layout (a distributor's stock-and-sale print-out):
//   chemist name + address + distributor's chemist code, then one line per product (code, name, sale qty, scheme qty, sale value), then the chemist subtotal.
// No AI: every line is read by pattern and then proved: each chemist subtotal and the printed grand total must equal the sum of the lines read.
// If anything does not add up the reader refuses, and the caller falls back to the AI reader.
const num = (s: string) => Number(s.replace(/,/g, ''))
const r2 = (x: number) => Math.round(x * 100) / 100

export type RsmRow = { chemist: string; chemist_code: string; product_code: string; product: string; sale_qty: number; free_qty: number; value: number }
export type RsmResult =
  | { ok: true; rows: RsmRow[]; chemists: number; total: number; company: string | null }
  | { ok: false; reason: string }

const ITEM = /^([A-Z]{0,3}\d{3,6})\s+(.+?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?[\d,]+\.\d\d)$/
const LONE = /^-?[\d,]+\.\d\d$/
const NOISE = [/^Companywise\s+Customerwise\s+Report/i, /^Item\s+Sale\s+Qty/i, /^Report\s+Date\s*:/i, /Page\s+\d+\s+of\s+\d+/i]

/** True when the text looks like this layout, so the caller can choose this reader before spending an AI call. */
export function looksLikeRsm(text: string): boolean {
  return /Companywise\s+Customerwise\s+Report/i.test(text) && /Item\s+Sale\s+Qty\s+Sch\.?\s*Qty/i.test(text)
}

export function parseRsmStockSale(text: string): RsmResult {
  if (!looksLikeRsm(text)) return { ok: false, reason: 'not the Companywise Customerwise layout' }
  const lines = text.split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean)
  const rows: RsmRow[] = []
  // The company name and address printed above the report title repeat at the top of every page; they must not be mistaken for the start of a chemist's heading.
  const colsAt = lines.findIndex(l => /^Item\s+Sale\s+Qty/i.test(l))
  const pageHeader = new Set(lines.slice(0, Math.max(0, colsAt)))
  let company: string | null = null
  let started = false
  let pending: string[] = []
  let cur: { name: string; code: string; sum: number; n: number } | null = null
  let grand: number | null = null
  let chemists = 0
  for (const l of lines) {
    const co = /^Company\s*:\s*(\S+)\s+(.+)$/i.exec(l)
    if (co) { started = true; company = company ?? co[2].trim(); continue }
    if (!started) continue
    const gt = /^Total\s+Sale\s+Value\s*:\s*(-?[\d,]+\.\d\d)$/i.exec(l)
    if (gt) { grand = num(gt[1]); continue }
    if (NOISE.some(re => re.test(l)) || pageHeader.has(l)) continue
    const it = ITEM.exec(l)
    if (it) {
      if (!cur) return { ok: false, reason: `product line "${l.slice(0, 50)}" has no chemist above it` }
      const value = num(it[5])
      rows.push({ chemist: cur.name, chemist_code: cur.code, product_code: it[1], product: it[2].trim(), sale_qty: Number(it[3]), free_qty: Number(it[4]), value })
      cur.sum += value; cur.n++
      continue
    }
    if (LONE.test(l)) {
      if (!cur || cur.n === 0) return { ok: false, reason: `a subtotal (${l}) has no product lines above it` }
      if (Math.abs(r2(cur.sum) - num(l)) > 0.005) return { ok: false, reason: `subtotal for ${cur.name} is ${l} but its lines add to ${r2(cur.sum).toFixed(2)}` }
      cur = null; pending = []; chemists++
      continue
    }
    // anything else is (part of) a chemist heading; the heading ends with the distributor's 6-digit chemist code
    pending.push(l)
    const head = pending.join(' ')
    const m = /^(.*?)\s*(\d{6})$/.exec(head)
    if (m && m[1]) {
      // a chemist whose lines run over a page break has its heading printed again on the next page: same code, same chemist
      if (cur && cur.n > 0 && cur.code === m[2]) { pending = []; continue }
      if (cur && cur.n > 0) return { ok: false, reason: `chemist ${cur.name} has no subtotal` }
      cur = { name: m[1].replace(/\s+/g, ' ').trim(), code: m[2], sum: 0, n: 0 }
      pending = []
    }
  }
  if (cur && cur.n > 0) return { ok: false, reason: `chemist ${cur.name} has no subtotal` }
  if (!rows.length) return { ok: false, reason: 'no product lines found' }
  const total = r2(rows.reduce((a, r) => a + r.value, 0))
  if (grand === null) return { ok: false, reason: 'the printed grand total was not found' }
  if (Math.abs(total - grand) > 0.005) return { ok: false, reason: `lines add to ${total.toFixed(2)} but the printed total is ${grand.toFixed(2)}` }
  return { ok: true, rows, chemists, total, company }
}

/**
 * The same report printed with a "Sch Disc" column, read from the PDF's cells (columns kept apart, "I01893 SLC FACE WASH 60GM 2 | 0 0 | 685.72"):
 * the plain text of such a PDF glues the quantity onto the product name, so the cell rows are the only safe source. Proved the same way:
 * every chemist subtotal and the printed grand total must equal the sum of the lines read, or the reader refuses.
 */
export function parseRsmGrid(grid: string[]): RsmResult {
  const lines = grid.map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean)
  const colsAt = lines.findIndex(l => /^Item\s+Sale\s+Qty/i.test(l))
  if (colsAt < 0 || !lines.some(l => /^Companywise\s+Customerwise\s+Report/i.test(l))) return { ok: false, reason: 'not the Companywise Customerwise layout' }
  const pageHeader = new Set(lines.slice(0, colsAt))
  const ITEM_G = /^([A-Z]{0,3}\d{3,6}) (.+?) (-?\d+(?:\.\d+)?) \| (-?\d+(?:\.\d+)?) (-?[\d,]+(?:\.\d+)?) \| (-?[\d,]+\.\d\d)$/
  const SUB_G = /^(-?[\d,]+(?:\.\d+)?) \| (-?[\d,]+\.\d\d)$/
  const GRAND_G = /^Total\s+Sale\s+Value\s*:\s*(?:-?[\d,]+(?:\.\d+)? \| )?(-?[\d,]+\.\d\d)$/i
  const HEAD_G = /^(.*?)([A-Z]{2}\d{3,4})(?: |$)/
  const rows: RsmRow[] = []
  let company: string | null = null
  let started = false
  let cur: { name: string; code: string; sum: number; n: number } | null = null
  let grand: number | null = null
  let chemists = 0
  for (const l of lines) {
    const co = /^Company\s*:\s*(\S+)\s+(.+)$/i.exec(l)
    if (co) { started = true; company = company ?? co[2].trim(); continue }
    if (!started) continue
    const gt = GRAND_G.exec(l)
    if (gt) { grand = num(gt[1]); continue }
    if (NOISE.some(re => re.test(l)) || pageHeader.has(l)) continue
    const it = ITEM_G.exec(l)
    if (it) {
      if (!cur) return { ok: false, reason: `product line "${l.slice(0, 50)}" has no chemist above it` }
      const value = num(it[6])
      rows.push({ chemist: cur.name, chemist_code: cur.code, product_code: it[1], product: it[2].trim(), sale_qty: Number(it[3]), free_qty: Number(it[4]), value })
      cur.sum += value; cur.n++
      continue
    }
    const sub = SUB_G.exec(l)
    if (sub) {
      if (!cur || cur.n === 0) return { ok: false, reason: `a subtotal (${l}) has no product lines above it` }
      if (Math.abs(r2(cur.sum) - num(sub[2])) > 0.005) return { ok: false, reason: `subtotal for ${cur.name} is ${sub[2]} but its lines add to ${r2(cur.sum).toFixed(2)}` }
      cur = null; chemists++
      continue
    }
    const h = HEAD_G.exec(l)
    if (!h) return { ok: false, reason: `unrecognised line "${l.slice(0, 60)}"` }
    // a chemist whose lines run over a page break has its heading printed again on the next page: same code, same chemist
    if (cur && cur.n > 0 && cur.code === h[2]) continue
    if (cur && cur.n > 0) return { ok: false, reason: `chemist ${cur.name} has no subtotal` }
    cur = { name: h[1].replace(/\s+/g, ' ').trim() || h[2], code: h[2], sum: 0, n: 0 }
  }
  if (cur && cur.n > 0) return { ok: false, reason: `chemist ${cur.name} has no subtotal` }
  if (!rows.length) return { ok: false, reason: 'no product lines found' }
  const total = r2(rows.reduce((a, r) => a + r.value, 0))
  if (grand === null) return { ok: false, reason: 'the printed grand total was not found' }
  if (Math.abs(total - grand) > 0.005) return { ok: false, reason: `lines add to ${total.toFixed(2)} but the printed total is ${grand.toFixed(2)}` }
  return { ok: true, rows, chemists, total, company }
}

const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
/** The chemist is written as "name + address + distributor code": the code keeps two look-alike chemists apart and makes next month's names match exactly. */
export function rsmToCsv(rows: RsmRow[]): string {
  const head = ['Chemist', 'Product Code', 'Product', 'Sale Qty', 'Free Qty', 'Sale Value']
  return [head.join(','), ...rows.map(r => [`${r.chemist} ${r.chemist_code}`, r.product_code, r.product, r.sale_qty, r.free_qty, r.value.toFixed(2)].map(esc).join(','))].join('\r\n') + '\r\n'
}
