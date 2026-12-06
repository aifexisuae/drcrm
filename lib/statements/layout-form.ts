// The column-mapping screen's logic: suggest a cell layout for a PDF report, turn the form into a layout, and test it on the PDF.
// Pure functions (no framework or database imports). A layout is only ever saved after it PROVES itself against the report's own totals.
import { amountIn, suggestColumns, runCellProfile, validateCellProfile, matchesProfile, type Run, type CellField, type CellProfile, type CellResult } from './cells'
import { parseAmount } from './layout'

export const FIELD_LABEL: Record<CellField, string> = {
  sr: 'Serial no', code: 'Item code', product: 'Product', packing: 'Packing', batch: 'Batch', qty: 'Quantity', freeqty: 'Free quantity', scheme: 'Scheme', rate: 'Rate',
  value: 'Value before tax', amount: 'Amount incl. tax', expiry: 'Expiry date', invoice: 'Invoice number', date: 'Invoice date', customer: 'Customer (chemist)',
}
export const FIELD_ORDER = Object.keys(FIELD_LABEL) as CellField[]

export type DraftColumn = { title: string; field: CellField | ''; from: number; to: number }
export type DraftCheck = { field: 'value' | 'amount' | ''; from: number; to: number; below: boolean }
export type Draft = {
  name: string; valueField: 'value' | 'amount'
  columns: DraftColumn[]
  chemistMode: 'heading' | 'column'; chemistPattern: string; chemistMaxX: number
  subtotal: string; grand: string
  checks: DraftCheck[]
  detect: string[]
}

type Row = { page: number; y: number; cells: Run[]; text: string }
function rowsOf(pages: Run[][]): Row[] {
  const out: Row[] = []
  pages.forEach((runs, page) => {
    const byY = new Map<number, Run[]>()
    for (const r of runs) { const k = Math.round(r.y * 10) / 10; byY.set(k, [...(byY.get(k) ?? []), r]) }
    for (const y of [...byY.keys()].sort((a, b) => b - a)) {
      const cells = (byY.get(y) ?? []).sort((a, b) => a.x - b.x)
      out.push({ page, y, cells, text: cells.map(c => c.s).join(' ').replace(/\s+/g, ' ').trim() })
    }
  })
  return out
}
/** The labels distributors give the last line of a statement. */
const GRAND_SRC = '^(grand\\s*total|net\\s*value\\s*of\\s*statement|statement\\s*total|net\\s*total|month\\s*total|total\\s*sales)'
const GRAND_RE = new RegExp(GRAND_SRC, 'i')
const esc = (s: string) => s.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*')

/** The first rows of the first page with where each cell starts, so a person can see which column a number sits in. */
export function sampleLines(pages: Run[][], limit = 40): { y: number; cells: { x: number; s: string }[] }[] {
  return rowsOf(pages.slice(0, 1)).slice(0, limit).map(r => ({ y: r.y, cells: r.cells.map(c => ({ x: c.x, s: c.s.trim() })) }))
}

function build(pages: Run[][], titles: { text: string; x: number; field: CellField | null }[], slack: number, rows: Row[]): Draft {
  const columns: DraftColumn[] = titles.map((t, i) => ({
    title: t.text, field: t.field ?? '', from: i === 0 ? 0 : Math.max(0, Math.round(t.x - slack)), to: i === titles.length - 1 ? Math.round(t.x + 220) : Math.max(1, Math.round(titles[i + 1].x - slack)),
  }))
  const hasCustomer = columns.some(c => c.field === 'customer')
  // The printed total sits under its column title, but numbers may start left of the title, so the nearest value/amount title decides.
  const money = titles.filter(t => t.field === 'value' || t.field === 'amount')
  const ofCol = (x: number) => [...money].sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0]?.field
  const head = rows.find(r => r.cells.length <= 4 && r.text.length >= 6 && !/\d{3,}/.test(r.text))
  const detect = [...new Set([head ? esc(head.text) : '', ...titles.map(t => t.text).filter(t => /[A-Za-z]{4}/.test(t) && t.length <= 24).slice(0, 2).map(esc)].filter(Boolean))]
  // A plain "Total 186235.23" on the last line is common too: take the last such row that carries an amount (not "Total of <chemist>").
  const PLAIN_TOTAL = /^total\b(?!\s+of\b)/i
  const grandRow = rows.find(r => GRAND_RE.test(r.text)) ?? [...rows].reverse().find(r => PLAIN_TOTAL.test(r.text) && r.cells.some(c => amountIn(c.s) !== null))
  const subRow = rows.find(r => /^total\s+of\b/i.test(r.text) || /^sub\s*-?\s*total/i.test(r.text))
  const subtotal = subRow ? (/^total\s+of\b/i.test(subRow.text) ? '^total\\s+of\\b' : '^sub\\s*-?\\s*total') : ''
  const checks: DraftCheck[] = []
  if (grandRow) {
    const next = rows.find(r => r.page === grandRow.page && r.y < grandRow.y && grandRow.y - r.y <= 2.5)
    for (const [src, below] of [[grandRow, false], [next, true]] as const) {
      // "Total sales: A  Total credit notes: B  Net: C": the lines add up to the net figure, the last number on the row.
      for (const c of /\bnet\b/i.test(src?.text ?? '') ? [...(src?.cells ?? [])].reverse() : (src?.cells ?? [])) {
        const f = ofCol(c.x)
        if ((f === 'value' || f === 'amount') && amountIn(c.s) !== null && !checks.some(k => k.field === f)) checks.push({ field: f, from: Math.max(0, Math.round(c.x - 15)), to: Math.round(c.x + 60), below })
      }
    }
  }
  let chemistPattern = '^(?<name>.+)$', chemistMaxX = 20
  if (!hasCustomer) {
    const first = rows.find(r => r.cells.length === 1 && r.cells[0].x < 40 && r.text.length >= 3 && !/^(grand\s*total|total|sub\s*total|page)\b/i.test(r.text) && !detect.some(d => new RegExp(d, 'i').test(r.text)))
    if (first) {
      chemistMaxX = Math.max(20, Math.ceil(first.cells[0].x) + 10)
      if (/^[A-Z0-9]{3,12}\s+-\s+\S/.test(first.text)) chemistPattern = '^(?<code>(?=[A-Z0-9]*\\d)[A-Z0-9]{3,12})\\s+-\\s+(?<name>.+)$'
    }
  }
  return {
    name: head ? head.text.slice(0, 70) : 'Statement layout', valueField: 'value', columns, chemistMode: hasCustomer ? 'column' : 'heading', chemistPattern, chemistMaxX,
    subtotal, grand: grandRow ? (/^grand\s*total/i.test(grandRow.text) ? '^grand\\s*total' : GRAND_RE.test(grandRow.text) ? GRAND_SRC : '^total\\b(?!\\s+of\\b)') : '', checks: checks.slice(0, 2), detect,
  }
}

export function draftToProfile(d: Draft): unknown {
  return {
    v: 2, type: 'cells', name: d.name, detect: d.detect.filter(Boolean),
    columns: d.columns.filter(c => c.field).map(c => ({ field: c.field, from: c.from, to: c.to })),
    ...(d.chemistMode === 'heading' && d.chemistPattern ? { chemist: { pattern: d.chemistPattern, maxX: d.chemistMaxX } } : {}),
    ...(d.subtotal ? { subtotal: d.subtotal } : {}), grand: d.grand,
    checks: d.checks.filter(c => c.field).map(c => ({ field: c.field, from: c.from, to: c.to, below: c.below })), valueField: d.valueField,
  }
}

export type Tested = { ok: true; profile: CellProfile; result: Extract<CellResult, { ok: true }>; detectOk: boolean } | { ok: false; reason: string }
/** Runs the draft on the PDF. `text` (the PDF's plain text) is used to check the layout will be recognised next month. */
export function testDraft(pages: Run[][], d: Draft, text?: string): Tested {
  const v = validateCellProfile(draftToProfile(d))
  if (!v.ok) return { ok: false, reason: v.reason }
  const r = runCellProfile(pages, v.profile)
  if (!r.ok) return { ok: false, reason: r.reason }
  return { ok: true, profile: v.profile, result: r, detectOk: text === undefined ? true : matchesProfile(text, v.profile) }
}

/** A starting layout for this PDF. Column edges are nudged left in steps until the lines add up to the printed totals (numbers often start left of their title). */
export function suggestDraft(pages: Run[][]): { draft: Draft; proved: boolean } | null {
  const rows = rowsOf(pages)
  let sc: ReturnType<typeof suggestColumns> = null
  for (const p of pages) { sc = suggestColumns(p); if (sc) break }
  if (!sc) return null
  const titles = [...sc.titles].sort((a, b) => a.x - b.x)
  let first: Draft = build(pages, titles, 30, rows)
  // Several column widths can add up to the printed total, because the total only depends on the value column. Among those, take the one where every number lands
  // cleanly in its own column (right-aligned numbers start left of their short titles, so a too-tight column hands a number to its neighbour).
  const proving: { d: Draft; score: number }[] = []
  for (let slack = 0; slack <= 90; slack += 3) {
    const d = build(pages, titles, slack, rows)
    if (slack === 30) first = d
    if (testDraft(pages, d).ok) proving.push({ d, score: cleanScore(rows, d) })
  }
  if (proving.length) {
    const best = Math.max(...proving.map(x => x.score))
    const top = proving.filter(x => x.score === best)
    return { draft: top[Math.floor(top.length / 2)].d, proved: true }
  }
  return { draft: first, proved: false }
}

const NUMERIC_FIELDS = new Set(['qty', 'freeqty', 'rate', 'scheme', 'value', 'amount'])
/** How many rows have at most one printed item in each numeric column: a count of rows read cleanly with this column layout. */
function cleanScore(rows: Row[], d: Draft): number {
  const cols = d.columns.filter(c => c.field && NUMERIC_FIELDS.has(c.field))
  let n = 0
  for (const r of rows) {
    if (r.cells.length < cols.length) continue
    if (cols.every(c => r.cells.filter(x => x.x >= c.from && x.x < c.to).length <= 1)) n++
  }
  return n
}

const num = (v: string | undefined, dflt = 0) => { const n = Number(v); return isFinite(n) && v !== undefined && v !== '' ? n : dflt }
export function draftFromForm(raw: Record<string, string>): Draft {
  const n = Math.min(24, Math.max(0, Math.floor(num(raw.ncols))))
  const columns: DraftColumn[] = []
  for (let i = 0; i < n; i++) {
    const f = raw[`col_${i}_field`] ?? ''
    columns.push({ title: (raw[`col_${i}_title`] ?? '').slice(0, 60), field: (FIELD_ORDER as string[]).includes(f) ? (f as CellField) : '', from: num(raw[`col_${i}_from`]), to: num(raw[`col_${i}_to`], 1) })
  }
  const checks: DraftCheck[] = [0, 1].map(j => ({ field: raw[`chk_${j}_field`] === 'value' ? 'value' as const : raw[`chk_${j}_field`] === 'amount' ? 'amount' as const : '' as const, from: num(raw[`chk_${j}_from`]), to: num(raw[`chk_${j}_to`], 1), below: raw[`chk_${j}_below`] === 'on' }))
  return {
    name: (raw.name ?? '').trim().slice(0, 80) || 'Statement layout', valueField: raw.value_field === 'amount' ? 'amount' : 'value', columns,
    chemistMode: raw.chemist_mode === 'column' ? 'column' : 'heading', chemistPattern: (raw.chemist_pattern ?? '').trim(), chemistMaxX: num(raw.chemist_maxx, 20),
    subtotal: (raw.subtotal ?? '').trim(), grand: (raw.grand ?? '').trim(), checks, detect: (raw.detect ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 6),
  }
}
