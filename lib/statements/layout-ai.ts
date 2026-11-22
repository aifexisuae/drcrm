// Teaching the reader a new statement layout. The AI sees a small, masked sample of the rows and proposes a layout profile (patterns);
// the profile is then run on the WHOLE file by plain code and must prove itself against the statement's own totals. If it does not,
// the AI is told exactly which row failed and why and tries again (a few times). The AI never supplies any amount that is imported.
// Pure apart from the `ask` callback the caller provides (so it can be unit tested with a fake model).
import { runProfile, validateProfile, type Profile, type RunResult } from './layout'

export type Ask = (messages: { role: 'system' | 'user' | 'assistant'; content: string }[]) => Promise<string | null>
export type Learned =
  | { ok: true; profile: Profile; result: Extract<RunResult, { ok: true }>; attempts: number }
  | { ok: false; reason: string; attempts: number }

/** Phone numbers and tax numbers are masked before anything leaves the platform: the shape is kept, the digits are not. */
export function maskForAi(row: string): string {
  return row
    .replace(/\b\d{2}[A-Z]{5}\d{4}[A-Z]\d[A-Z\d][A-Z\d]\b/g, m => m.replace(/[A-Z]/g, 'A').replace(/\d/g, '9'))
    .replace(/\b\d{8,}\b/g, m => '9'.repeat(m.length))
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, 'name@example.com')
}

/** The start, a stretch from the middle (so page breaks show up), and the end of the document, with row numbers. */
export function sampleRows(rows: string[], head = 70, mid = 40, tail = 25): string {
  const idx = new Set<number>()
  const add = (a: number, b: number) => { for (let i = Math.max(0, a); i < Math.min(rows.length, b); i++) idx.add(i) }
  add(0, head)
  if (rows.length > head + tail + mid) { const m = Math.floor(rows.length / 2); add(m, m + mid) }
  add(rows.length - tail, rows.length)
  const out: string[] = []
  let prev = -2
  for (const i of [...idx].sort((a, b) => a - b)) {
    if (i !== prev + 1) out.push('…')
    out.push(`${i + 1}: ${maskForAi(rows[i]).slice(0, 220)}`)
    prev = i
  }
  return out.join('\n')
}

export const LAYOUT_SYSTEM = `You describe the layout of a pharmaceutical distributor's sales statement so that a program can read it. You do NOT extract any numbers yourself.
The statement was converted to text rows; the cells of a row are separated by " | " and rows are numbered. Return ONLY one JSON object (no commentary, no code fences):
{"name": string, "start": string?, "ignore": string[], "chemist": string?, "item": string, "subtotal": string?, "grand_total": string?}
All values are JavaScript regular expression sources, matched case-insensitively against ONE row (the text after "N: "). Use named groups:
- "item" (one product line): (?<product>…) (?<sale_qty>…) (?<value>…) and optionally (?<product_code>…) (?<free_qty>…). value is the amount for that line as printed.
- "chemist" (the heading of a customer / chemist / pharmacy block that is followed by its product lines): (?<name>…) and (?<code>…) for the distributor's own customer code if one is printed. A heading may wrap over several rows: they are joined with a space before matching. Omit "chemist" only when every product line also names its chemist; then give (?<chemist_name>…) and (?<chemist_code>…) inside "item".
- "subtotal": the row that totals one chemist's lines, group (?<value>…). "grand_total": the row with the total of the whole report, group (?<value>…). Include them whenever the document prints them: they are how the result is proved.
- "ignore": titles, column headings, page footers, dates and addresses. Make every ignore pattern SPECIFIC: a customer name can start with the same words as the company name, so never ignore on a short prefix alone.
- "start": optional, the first row after which the data begins.
Every row of the document after "start" must be matched by exactly one of ignore, chemist, item, subtotal or grand_total, otherwise the program refuses the file. Anchor patterns with ^ and $. Amounts may contain thousands commas. Do not use nested repetition such as (a+)+.`

export function layoutPrompt(sample: string, retry?: { previous: unknown; reason: string; around: string }): string {
  const base = `Here is a sample of the statement (start, middle and end):\n${sample}\n\nReturn the JSON profile.`
  if (!retry) return base
  return `${base}\n\nYour previous profile was:\n${JSON.stringify(retry.previous)}\n\nIt was run on the whole document and failed: ${retry.reason}\nThe rows around the failure:\n${retry.around}\n\nReturn a corrected JSON profile.`
}

export function parseProfileReply(reply: string | null | undefined): unknown | null {
  if (!reply) return null
  const t = reply.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '')
  const a = t.indexOf('{'); const b = t.lastIndexOf('}')
  if (a < 0 || b <= a) return null
  try { return JSON.parse(t.slice(a, b + 1)) } catch { return null }
}

const around = (rows: string[], n: number | undefined) => {
  if (!n) return '(no row)'
  return rows.slice(Math.max(0, n - 5), n + 3).map((r, i) => `${Math.max(0, n - 5) + i + 1}: ${maskForAi(r).slice(0, 220)}`).join('\n')
}

export async function learnProfile(o: { rows: string[]; ask: Ask; maxAttempts?: number }): Promise<Learned> {
  const { rows, ask } = o
  const max = o.maxAttempts ?? 3
  if (rows.length < 3) return { ok: false, reason: 'the document has too little text', attempts: 0 }
  const sample = sampleRows(rows)
  let retry: { previous: unknown; reason: string; around: string } | undefined
  let lastWhy = 'the AI did not return a usable profile'
  for (let attempt = 1; attempt <= max; attempt++) {
    const reply = await ask([{ role: 'system', content: LAYOUT_SYSTEM }, { role: 'user', content: layoutPrompt(sample, retry) }])
    const raw = parseProfileReply(reply)
    if (!raw) { lastWhy = 'the AI did not return a JSON profile'; retry = retry ?? undefined; continue }
    const v = validateProfile(raw)
    if (!v.ok) { lastWhy = v.reason; retry = { previous: raw, reason: v.reason, around: '(not run)' }; continue }
    const r = runProfile(rows, v.profile)
    if (r.ok) return { ok: true, profile: v.profile, result: r, attempts: attempt }
    lastWhy = r.reason
    retry = { previous: v.profile, reason: r.reason, around: around(rows, r.row) }
  }
  return { ok: false, reason: lastWhy, attempts: max }
}
