// Compare Nemus's own consolidation (a sheet per doctor) with what the application worked out. Pure functions, unit tested.
import { normHeader, parseNumber } from './statements/parse'

export type Theirs = { row: number; code: string; amount: number }
const CODE = ['doctor code', 'dr code', 'code', 'doctor id']
const AMOUNT = ['amount', 'business', 'business value', 'ptr value', 'ptr', 'total', 'value', 'payable', 'net payable', 'sale value', 'sales value']

/** Finds the header row, then reads Doctor Code and an amount column. Rows with no usable code or amount are reported, never dropped silently. */
export function parseTheirs(table: unknown[][], amountColumn?: string): { rows: Theirs[]; errors: { row: number; message: string }[]; fatal?: string; amountHeader?: string } {
  let hi = -1, ci = -1, ai = -1
  for (let i = 0; i < Math.min(table.length, 20); i++) {
    const h = (table[i] ?? []).map(normHeader)
    const c = h.findIndex(x => CODE.includes(x))
    if (c < 0) continue
    const wanted = amountColumn ? normHeader(amountColumn) : ''
    const a = wanted ? h.findIndex(x => x === wanted) : h.findIndex((x, k) => k !== c && AMOUNT.includes(x))
    if (a >= 0) { hi = i; ci = c; ai = a; break }
  }
  if (hi < 0) return { rows: [], errors: [], fatal: 'Could not find the columns. The sheet needs a “Doctor code” column and an amount column (for example “Amount”, “PTR value” or “Payable”).' }
  const rows: Theirs[] = [], errors: { row: number; message: string }[] = []
  const seen = new Set<string>()
  for (let r = hi + 1; r < table.length; r++) {
    const cells = table[r] ?? []
    if (cells.every(c => String(c ?? '').trim() === '')) continue
    const code = String(cells[ci] ?? '').trim()
    if (!code || /^total/i.test(code)) continue
    const amount = parseNumber(cells[ai])
    if (amount === null) { errors.push({ row: r + 1, message: `Amount “${String(cells[ai] ?? '')}” is not a number.` }); continue }
    const k = code.toLowerCase()
    if (seen.has(k)) { errors.push({ row: r + 1, message: `Doctor code ${code} appears more than once; only the first is used.` }); continue }
    seen.add(k)
    rows.push({ row: r + 1, code, amount })
  }
  return { rows, errors, amountHeader: String((table[hi] ?? [])[ai] ?? '') }
}

export type AppFigure = { code: string; name: string; amount: number }
export type Status = 'match' | 'differs' | 'only_theirs' | 'only_app'
export type Line = { code: string; name: string; theirs: number | null; app: number | null; diff: number | null; status: Status }
const r2 = (x: number) => Math.round(x * 100) / 100

export function compare(theirs: Theirs[], app: AppFigure[], tolerance = 1): { lines: Line[]; summary: Record<Status, number> } {
  const a = new Map(app.map(x => [x.code.toLowerCase(), x]))
  const used = new Set<string>()
  const lines: Line[] = []
  for (const t of theirs) {
    const k = t.code.toLowerCase(), x = a.get(k)
    if (!x) { lines.push({ code: t.code, name: '', theirs: t.amount, app: null, diff: null, status: 'only_theirs' }); continue }
    used.add(k)
    const diff = r2(x.amount - t.amount)
    lines.push({ code: x.code, name: x.name, theirs: t.amount, app: x.amount, diff, status: Math.abs(diff) <= tolerance ? 'match' : 'differs' })
  }
  for (const x of app) if (!used.has(x.code.toLowerCase()) && x.amount !== 0) lines.push({ code: x.code, name: x.name, theirs: null, app: x.amount, diff: null, status: 'only_app' })
  const order: Record<Status, number> = { differs: 0, only_theirs: 1, only_app: 2, match: 3 }
  lines.sort((p, q) => order[p.status] - order[q.status] || Math.abs(q.diff ?? 0) - Math.abs(p.diff ?? 0) || p.code.localeCompare(q.code))
  const summary = { match: 0, differs: 0, only_theirs: 0, only_app: 0 } as Record<Status, number>
  for (const l of lines) summary[l.status]++
  return { lines, summary }
}

const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
const LABEL: Record<Status, string> = { match: 'Match', differs: 'Differs', only_theirs: 'Only in your sheet', only_app: 'Only in the application' }
export const statusLabel = (s: Status) => LABEL[s]
export function toCsv(lines: Line[]): string {
  return '﻿' + [['Doctor code', 'Doctor', 'Your sheet', 'Application', 'Difference (application − sheet)', 'Result'].join(','),
    ...lines.map(l => [l.code, l.name, l.theirs ?? '', l.app ?? '', l.diff ?? '', LABEL[l.status]].map(esc).join(','))].join('\r\n') + '\r\n'
}
