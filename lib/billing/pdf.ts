import { APP_NAME } from '@/lib/brand'
import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib'
import { monthName } from './calc'
import type { Bill } from './data'

/** The standard PDF fonts have no ₹ or other symbols outside Latin-1, so amounts are written with the currency code. */
const safe = (s: string) => s.replace(/₹/g, 'INR ').replace(/[\u00a0\u202f]/g, ' ').replace(/[^\x20-\x7e\xa1-\xff]/g, '?')
const amount = (v: number, c: string) => `${c} ${new Intl.NumberFormat(c === 'INR' ? 'en-IN' : 'en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(v))}`

export async function billPdf(bill: Bill, orgName: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold)
  let page = doc.addPage([595, 842]), y = 790
  const fit = (s: string, f: PDFFont, size: number, width: number) => { let t = safe(s); while (t && f.widthOfTextAtSize(t, size) > width) t = t.slice(0, -1); return t }
  const text = (s: string, x: number, size = 10, f = font, width = 500) => page.drawText(fit(s, f, size, width), { x, y, size, font: f, color: rgb(0.06, 0.09, 0.16) })
  const right = (s: string, size = 10, f = font) => text(s, 545 - f.widthOfTextAtSize(safe(s), size), size, f)
  const down = (h: number) => { y -= h; if (y < 60) { page = doc.addPage([595, 842]); y = 790 } }
  const rule = () => { page.drawLine({ start: { x: 50, y: y + 12 }, end: { x: 545, y: y + 12 }, thickness: 0.6, color: rgb(0.8, 0.82, 0.87) }) }

  text(bill.status === 'draft' ? `${APP_NAME} - DRAFT statement of charges` : `${APP_NAME} - Statement of charges`, 50, 16, bold); down(26)
  text(orgName, 50, 12, bold); down(16)
  text(`Month: ${monthName(bill.month)}${bill.due_date ? `     Due: ${bill.due_date}` : ''}`, 50); down(30)
  text('Charge', 50, 10, bold); text('Quantity used', 195, 10, bold); text('Rate', 345, 10, bold); right('Amount', 10, bold); down(20)
  for (const l of [...bill.lines, ...bill.adjustments.map(a => ({ label: 'Adjustment', quantity: a.reason, rate: '', amount: a.amount }))]) {
    rule(); text(l.label, 50, 9, font, 140); text(l.quantity, 195, 9, font, 145); text(l.rate, 345, 9, font, 110); right(amount(l.amount, bill.currency), 9); down(18)
  }
  rule(); down(6)
  for (const [label, v, f] of [['Before tax', bill.subtotal, font], [`Tax ${Number(bill.tax_pct)}%`, bill.tax, font], ['Total', bill.total, bold]] as const) {
    text(label, 345, 10, f); right(amount(v, bill.currency), 10, f); down(18)
  }
  down(24)
  text('This is a statement of charges, not a tax invoice.', 50, 8)
  return doc.save()
}
