// Recognises, from its own text, a report that lists invoices (a sales register, bill register, item-wise invoice statement) as opposed to a stock-and-sale
// (product-wise) report. Used when the type chosen at upload does not fit the file, so a person who picked the default type still gets a correct read.
// Pure function (no framework or database imports).
const HEAD_NO = /\b(inv(oice)?|bill|doc(ument)?|vch|voucher)\.?\s*(no|number|#)\b/i
const HEAD_WHO = /\b(customer|party|chemist|pharmacy|particulars)\b/i
const DATE = /\b\d{1,2}[-/. ](\d{1,2}|[A-Za-z]{3})[-/. ]\d{2,4}\b/

export function looksLikeInvoiceRegister(text: string): boolean {
  const lines = text.split(/\r?\n/)
  const head = lines.some(l => HEAD_NO.test(l) && /\bdate\b/i.test(l) && HEAD_WHO.test(l))
  if (!head) return false
  return lines.filter(l => DATE.test(l)).length >= 5
}

/** A product-wise stock-and-sale report: chemist headings, product lines with Sale / Free columns, customer totals, and no invoice listing. */
export function looksLikeStockSale(text: string): boolean {
  if (looksLikeInvoiceRegister(text)) return false
  const lines = text.split(/\r?\n/)
  const head = lines.some(l => /\bsale\b/i.test(l) && /\bfree\b/i.test(l) && /\b(value|amt|amount)\b/i.test(l))
  const blocks = lines.filter(l => /^\s*(customer|chemist|party)\s*(total|:)/i.test(l)).length
  return head && blocks >= 2
}
