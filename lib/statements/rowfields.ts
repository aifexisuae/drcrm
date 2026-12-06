// Turns the loose "what the row said" text of a statement row into real fields: batch, expiry, rate, scheme %, free quantity, tax.
// Pure, no framework or database imports. Every reader (Excel, Avenues, cell layouts, AI) leaves the extra columns in `detail`
// as "col:<header>", so one function here covers them all. Nothing is guessed: a value is filled only when a header says what it is.
import { parseNumber } from './parse'

export type RowFields = {
  batch_no: string | null; expiry_date: string | null; rate: number | null
  scheme_pct: number | null; free_qty: number | null; tax_amount: number | null
}
export const EMPTY_FIELDS: RowFields = { batch_no: null, expiry_date: null, rate: null, scheme_pct: null, free_qty: null, tax_amount: null }

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}%]+/gu, ' ').trim()
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const pad = (n: number) => String(n).padStart(2, '0')
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate()
const fullYear = (y: number) => (y < 100 ? 2000 + y : y)

/** Expiry dates as printed: 31-10-2027, 2027-10-31, 10/2027, 10-27, Oct-27, Oct 2027. Month-and-year means the last day of that month. */
export function parseExpiry(v: unknown): string | null {
  const s = String(v ?? '').trim().toLowerCase()
  if (!s) return null
  let m: RegExpMatchArray | null
  const ok = (y: number, mo: number, d: number) => (mo >= 1 && mo <= 12 && d >= 1 && d <= lastDay(y, mo) && y >= 2000 && y <= 2100 ? `${y}-${pad(mo)}-${pad(d)}` : null)
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) return ok(+m[1], +m[2], +m[3])
  if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/))) return ok(fullYear(+m[3]), +m[2], +m[1])
  if ((m = s.match(/^(\d{1,2})[-/.](\d{2,4})$/))) { const y = fullYear(+m[2]); return ok(y, +m[1], lastDay(y, +m[1])) }
  if ((m = s.match(/^([a-z]{3})[a-z]*[-/. ]+(\d{2,4})$/))) { const mo = MONTHS.indexOf(m[1]) + 1; if (mo) { const y = fullYear(+m[2]); return ok(y, mo, lastDay(y, mo)) } }
  if ((m = s.match(/^(\d{1,2})[-/. ]+([a-z]{3})[a-z]*[-/. ]+(\d{2,4})$/))) { const mo = MONTHS.indexOf(m[2]) + 1; return mo ? ok(fullYear(+m[3]), mo, +m[1]) : null }
  return null
}

/** Reads the fields from a row's detail. Columns that the reader already mapped (reference, date, chemist, item, qty) are never touched. */
export function rowFields(detail: Record<string, unknown> | null | undefined): RowFields {
  const out: RowFields = { ...EMPTY_FIELDS }
  if (!detail) return out
  let taxSum = 0, taxSeen = false, inclTax: number | null = null
  for (const [k, raw] of Object.entries(detail)) {
    if (!k.startsWith('col:') || raw === null || raw === undefined || String(raw).trim() === '') continue
    const h = norm(k.slice(4)), val = String(raw).trim()
    if (/^(batch|batch no|batch number|batch no\.|lot|lot no|lot number)$/.test(h)) { out.batch_no = out.batch_no ?? val.slice(0, 40); continue }
    if (/^(expiry|expiry date|exp|exp date|expiration|expiration date|expires|expiry dt)$/.test(h)) { out.expiry_date = out.expiry_date ?? parseExpiry(val); continue }
    if (/^(rate|unit rate|unit price|price|net rate|sale rate|ptr|pts)$/.test(h)) { const n = parseNumber(val); if (n !== null && out.rate === null) out.rate = n; continue }
    if (/^(free|free qty|free quantity|bonus|bonus qty)$/.test(h)) { const n = parseNumber(val); if (n !== null && out.free_qty === null) out.free_qty = n; continue }
    if (/^scheme( %| pct| percent| percentage| discount| disc| disc %| discount %)?$|^(sch|sch %)$/.test(h)) { const n = parseNumber(val); if (n !== null && out.scheme_pct === null) out.scheme_pct = n; continue }
    // Amount including tax is kept to work the tax out when no tax column exists.
    if (/(incl|including|with) (tax|gst|vat)|gross (amount|value)|total with tax/.test(h)) { const n = parseNumber(val); if (n !== null && inclTax === null) inclTax = n; continue }
    // A tax amount, never a tax id, a rate or a percentage.
    if (/(^| )(tax|gst|vat|cgst|sgst|igst|utgst)( amt| amount| value)?( |$)/.test(h) && !/(id|no|number|gstin|trn|%|rate|percent|pct|incl|including)/.test(h)) {
      const n = parseNumber(val); if (n !== null) { taxSum += n; taxSeen = true }
    }
  }
  if (taxSeen) out.tax_amount = Math.round(taxSum * 100) / 100
  else if (inclTax !== null) {
    const base = parseNumber(detail.raw_amount as string | null)
    if (base !== null && inclTax >= base && inclTax - base < base) out.tax_amount = Math.round((inclTax - base) * 100) / 100   // only when it looks like a tax on top of the amount
  }
  return out
}

/** The product NAME as the distributor printed it, from a column titled like a product name. Empty when the file has only an item code. */
export function printedProductName(detail: Record<string, unknown> | null | undefined): string | null {
  if (!detail) return null
  for (const [k, raw] of Object.entries(detail)) {
    if (!k.startsWith('col:') || raw === null || raw === undefined) continue
    const h = norm(k.slice(4)), val = String(raw).trim()
    if (val && /^(product|product name|product description|item name|item description|description|particulars|medicine|medicine name|drug name|material|material name|article|article name)$/.test(h)) return val.slice(0, 160)
  }
  return null
}
