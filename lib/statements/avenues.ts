// Avenues Pharma "Area Wise Sales Report" (a PDF that stores its text column by column). Read from the position of every
// printed cell, then proved: each chemist's lines must add up to the printed "Total of …", and everything to the "Grand Total".
import { parseNumber } from './parse'
import { HEADER } from './pdf'

export type Run = { x: number; y: number; s: string }
export type AvRow = { invoice_ref: string; date: string; customer: string; chemist_code: string; code: string; product: string; batch: string; qty: number; value: number; with_tax: number; expiry: string; scheme: number; rate: number }
export type AvResult = { ok: true; rows: AvRow[]; chemists: number; total: number; totalWithTax: number } | { ok: false; reason: string }

export function looksLikeAvenues(text: string): boolean {
  return /area\s*wise\s*sales\s*report/i.test(text) && /inv\.?\s*date/i.test(text) && /item\s*value/i.test(text) && /exp\.?\s*date/i.test(text)
}

// Column bands taken from the report's header (x of each printed header, values are right-aligned so bands are wide).
const BANDS: [string, number, number][] = [
  ['sr', 0, 30], ['code', 30, 70], ['name', 70, 212], ['pack', 212, 268], ['batch', 268, 345], ['qty', 345, 380], ['fqty', 380, 405],
  ['sch', 405, 440], ['rate', 440, 490], ['value', 490, 545], ['exp', 545, 600], ['amount', 600, 700], ['inv', 700, 765], ['date', 765, 900],
]
const band = (x: number) => BANDS.find(b => x >= b[1] && x < b[2])?.[0] ?? ''
const num = (s: string) => parseNumber(s.replace(/,/g, '').trim())
const iso = (d: string) => { const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(d.trim()); return m ? `${m[3]}-${m[2]}-${m[1]}` : '' }
const near = (a: number, b: number) => Math.abs(a - b) < 0.015

/** pages: the text runs of each page with their x/y position on the page. */
export function parseAvenues(pages: Run[][]): AvResult {
  const rows: AvRow[] = []
  let customer = '', code = '', chemists = 0
  let sumV = 0, sumA = 0, blockV = 0, blockA = 0, grand: { v: number; a: number } | null = null
  for (const runs of pages) {
    const byY = new Map<number, Run[]>()
    for (const r of runs) { const k = Math.round(r.y * 10) / 10; byY.set(k, [...(byY.get(k) ?? []), r]) }
    const ys = [...byY.keys()].sort((a, b) => b - a)
    for (const y of ys) {
      const cells = (byY.get(y) ?? []).sort((a, b) => a.x - b.x)
      const first = cells[0]
      const text = cells.map(c => c.s).join(' ').trim()
      const below = (lo: number, hi: number) => [...(byY.get(ys.find(k => k < y && y - k <= 2.5) ?? -1) ?? [])].filter(c => c.x >= lo && c.x < hi).map(c => num(c.s)).find(n => n !== null) ?? null
      const here = (lo: number, hi: number) => cells.filter(c => c.x >= lo && c.x < hi).map(c => num(c.s)).find(n => n !== null) ?? null
      if (/^grand\s*total/i.test(text)) {
        const a = here(560, 760), v = below(440, 600) ?? here(440, 560)
        if (a !== null && v !== null) grand = { v, a }
        continue
      }
      if (/^total\s+of/i.test(text)) {
        const a = here(560, 760), v = below(440, 600) ?? here(440, 560)
        if (a === null || v === null) return { ok: false, reason: 'a subtotal could not be read' }
        if (!near(blockV, v) || !near(blockA, a)) return { ok: false, reason: `the lines for ${customer || 'a chemist'} add to ${blockV.toFixed(2)} but the report prints ${v.toFixed(2)}` }
        blockV = 0; blockA = 0
        continue
      }
      if (first && first.x < 20 && cells.length === 1) {
        const m = /^((?=[A-Z0-9]*\d)[A-Z0-9]{3,12})\s+-\s+(.+)$/.exec(text)
        if (m) { code = m[1]; customer = m[2].trim(); chemists++; blockV = 0; blockA = 0 }
        continue
      }
      const col = (k: string) => cells.filter(c => band(c.x) === k).map(c => c.s).join(' ').replace(/\s+/g, ' ').trim()
      const inv = col('inv'), sr = col('sr')
      if (!/^\d+$/.test(sr) || !inv) continue
      const value = num(col('value')), withTax = num(col('amount')), qty = num(col('qty')), date = iso(col('date'))
      if (value === null || withTax === null || qty === null || !date || !customer) return { ok: false, reason: `a line for invoice ${inv} could not be read` }
      rows.push({ invoice_ref: inv, date, customer, chemist_code: code, code: col('code'), product: col('name'), batch: col('batch'), qty, value, with_tax: withTax, expiry: col('exp'), scheme: num(col('sch')) ?? 0, rate: num(col('rate')) ?? 0 })
      sumV += value; sumA += withTax; blockV += value; blockA += withTax
    }
  }
  if (!rows.length) return { ok: false, reason: 'no product lines found' }
  if (!grand) return { ok: false, reason: 'the Grand Total line was not found' }
  if (!near(sumV, grand.v) || !near(sumA, grand.a)) return { ok: false, reason: `the lines add to ${sumV.toFixed(2)} but the Grand Total is ${grand.v.toFixed(2)}` }
  return { ok: true, rows, chemists, total: grand.v, totalWithTax: grand.a }
}

const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
/** The standard invoice layout. Value is the sale value before tax (what the other distributors report); product code is the distributor's own. */
export function avenuesToCsv(rows: AvRow[]): string {
  return [HEADER.join(','), ...rows.map(r => [r.invoice_ref, r.date, `${r.customer} ${r.chemist_code}`, '', r.code, r.qty, r.value.toFixed(2), '', ''].map(esc).join(','))].join('\r\n') + '\r\n'
}
