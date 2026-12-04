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

/** Keeps a row only if what it names really appears in the PDF text: the chemist, the product and invoice reference when given, and the amount when given. */
export function verifyUnified(rows: URow[], source: string): { ok: URow[]; rejected: { row: URow; why: string }[] } {
  const src = sq(source), srcDigits = digits(source)
  const ok: URow[] = [], rejected: { row: URow; why: string }[] = []
  for (const r of rows) {
    const who = text(r.chemist), prod = text(r.product), inv = text(r.invoice_ref)
    const amt = parseNumber(r.amount as string | number), qty = parseNumber(r.qty as string | number)
    if (!who || (!prod && amt === null)) { rejected.push({ row: r, why: 'incomplete' }); continue }
    if (!src.includes(sq(who))) { rejected.push({ row: r, why: `chemist ${who} is not in the PDF text` }); continue }
    if (prod && !src.includes(sq(prod))) { rejected.push({ row: r, why: `product ${prod} is not in the PDF text` }); continue }
    if (inv && !src.includes(sq(inv))) { rejected.push({ row: r, why: `reference ${inv} is not in the PDF text` }); continue }
    if (amt !== null && Math.abs(amt) >= 1) {
      const a = Math.abs(amt), forms = [a.toFixed(2), a.toFixed(0), String(a)].map(digits).filter(f => f.length >= 2)
      if (!forms.some(f => srcDigits.includes(f))) { rejected.push({ row: r, why: `amount ${a} is not in the PDF text` }); continue }
    }
    if (!prod && qty === null && amt === null) { rejected.push({ row: r, why: 'incomplete' }); continue }
    ok.push(r)
  }
  return { ok, rejected }
}

/** What the rows describe. Invoice references on most rows: invoice lines. Else products with quantities: a product-wise report. Else chemist and amount only. */
export function shapeOf(rows: URow[]): Shape {
  if (!rows.length) return 'amount_only'
  const share = (f: (r: URow) => boolean) => rows.filter(f).length / rows.length
  if (share(r => !!text(r.invoice_ref) && parseNumber(r.amount as string | number) !== null) >= 0.6) return 'invoice'
  if (share(r => !!text(r.product) && parseNumber(r.qty as string | number) !== null) >= 0.6) return 'product'
  return 'amount_only'
}

const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
const isoOk = (d: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(text(d))

/** The file the rest of the pipeline reads. Invoice lines keep product, free quantity and rate as extra columns so nothing printed is lost. */
export function unifiedToCsv(rows: URow[], shape: Shape, ctx: { periodEnd: string; key: string }): { csv: string; kind: 'invoice' | 'stock_sale'; madeRefs: number; datedByMonth: number } {
  if (shape === 'product') {
    return { kind: 'stock_sale', madeRefs: 0, datedByMonth: 0, csv: [SS_HEADER.join(','), ...rows.map(r => [r.chemist, r.product, r.pack ?? '', r.qty ?? '', r.free_qty ?? ''].map(esc).join(','))].join('\r\n') + '\r\n' }
  }
  let madeRefs = 0, datedByMonth = 0, n = 0
  const extras = [['Product Name', (r: URow) => r.product ?? ''], ['Free Qty', (r: URow) => r.free_qty ?? ''], ['Rate', (r: URow) => r.rate ?? '']] as const
  const used = extras.filter(([, f]) => rows.some(r => text(f(r)) !== ''))
  const lines = rows.map(r => {
    n++
    let inv = text(r.invoice_ref); if (!inv) { inv = `${ctx.key}-${n}`; madeRefs++ }
    let date = text(r.date); if (!isoOk(date)) { date = ctx.periodEnd; datedByMonth++ }
    const amount = parseNumber(r.amount as string | number) ?? 0
    return [inv, date, r.chemist, '', '', r.qty ?? '', amount, r.doc_type ?? '', r.collected ?? '', ...used.map(u => u[1](r))].map(esc).join(',')
  })
  return { kind: 'invoice', madeRefs, datedByMonth, csv: [[...HEADER, ...used.map(u => u[0])].join(','), ...lines].join('\r\n') + '\r\n' }
}
