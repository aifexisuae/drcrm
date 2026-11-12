// Turning the text of a PDF statement into rows. The AI proposes rows; every row is then checked against the PDF text
// so a value the model invented can never reach the ledger.
import { parseNumber } from './parse'

export const HEADER = ['Invoice No', 'Invoice Date', 'Customer Name', 'Tax ID', 'Item Code', 'Qty', 'Amount', 'Voucher Type', 'Collected Amount']
export const MAX_CHUNKS = 12
const CHUNK_CHARS = 3000

export type AiRow = {
  invoice_ref: string; date: string; pharmacy_name: string; tax_id?: string | null; sku?: string | null
  quantity?: number | string | null; value: number | string; doc_type?: string | null; collected?: number | string | null
}

/** Splits on line boundaries so a row is never cut in half. */
export function chunkText(text: string, size = CHUNK_CHARS): { chunks: string[]; truncated: boolean } {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  const chunks: string[] = []
  let cur = ''
  for (const l of lines) {
    if (cur.length + l.length + 1 > size && cur) { chunks.push(cur); cur = '' }
    cur += (cur ? '\n' : '') + l
  }
  if (cur) chunks.push(cur)
  return { chunks: chunks.slice(0, MAX_CHUNKS), truncated: chunks.length > MAX_CHUNKS }
}

export const SYSTEM_PROMPT = `You convert text taken from a pharmaceutical distributor's sales statement into structured rows.
Return ONLY a JSON array, no commentary and no code fences. One object per invoice, credit note, return or cancellation line:
{"invoice_ref": string, "date": "YYYY-MM-DD", "pharmacy_name": string, "tax_id": string|null, "sku": string|null, "quantity": number|null, "value": number, "doc_type": "invoice"|"credit_note"|"return"|"cancellation", "collected": number|null}
Rules: copy names, numbers and references exactly as printed; never invent or estimate a value; skip headers, page numbers, subtotals and grand totals; if a row is unclear, leave it out; value is the amount as a plain number without currency symbols or thousand separators. If nothing in the text is a transaction row, return [].`

export function userPrompt(chunk: string): string {
  return `Statement text:\n"""\n${chunk}\n"""`
}

/** Pulls the JSON array out of a model reply, tolerating code fences and surrounding words. */
export function parseAiRows(reply: string): AiRow[] {
  const s = reply.replace(/```(?:json)?/gi, '')
  const a = s.indexOf('['), b = s.lastIndexOf(']')
  if (a < 0) return []
  if (b <= a) return salvage(s)
  try {
    const j = JSON.parse(s.slice(a, b + 1))
    return Array.isArray(j) ? j.filter(r => r && typeof r === 'object') as AiRow[] : []
  } catch { return salvage(s) }
}

/** A reply cut off by the model's output limit still contains complete objects; keep those. */
function salvage(s: string): AiRow[] {
  const out: AiRow[] = []
  for (const m of s.matchAll(/\{[^{}]*\}/g)) { try { const o = JSON.parse(m[0]); if (o && typeof o === 'object') out.push(o) } catch { /* skip */ } }
  return out
}

const digits = (s: string) => s.replace(/[^0-9]/g, '')
const squash = (s: string) => s.toLowerCase().replace(/\s+/g, '')

/** Keeps a row only if its invoice number and amount really appear in the PDF text. */
export function verifyRows(rows: AiRow[], source: string): { ok: AiRow[]; rejected: { row: AiRow; why: string }[] } {
  const src = squash(source)
  const srcDigits = digits(source)
  const ok: AiRow[] = [], rejected: { row: AiRow; why: string }[] = []
  for (const r of rows) {
    const inv = String(r.invoice_ref ?? '').trim(), name = String(r.pharmacy_name ?? '').trim()
    const v = parseNumber(r.value)
    if (!inv || !name || v === null || !/^\d{4}-\d{2}-\d{2}$/.test(String(r.date ?? ''))) { rejected.push({ row: r, why: 'incomplete' }); continue }
    if (!src.includes(squash(inv))) { rejected.push({ row: r, why: `invoice number ${inv} is not in the PDF text` }); continue }
    const abs = Math.abs(v)
    const forms = [abs.toFixed(2), abs.toFixed(0), String(abs)].map(digits).filter(Boolean)
    if (!forms.some(f => srcDigits.includes(f))) { rejected.push({ row: r, why: `amount ${abs} is not in the PDF text` }); continue }
    ok.push(r)
  }
  return { ok, rejected }
}

const esc = (v: unknown) => {
  const s = v == null ? '' : String(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
export function rowsToCsv(rows: AiRow[]): string {
  const lines = [HEADER.join(',')]
  for (const r of rows) {
    lines.push([r.invoice_ref, r.date, r.pharmacy_name, r.tax_id ?? '', r.sku ?? '', r.quantity ?? '', r.value, r.doc_type ?? '', r.collected ?? ''].map(esc).join(','))
  }
  return lines.join('\r\n') + '\r\n'
}
