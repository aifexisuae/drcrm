import { describe, it, expect, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { suggestDraft, testDraft, draftFromForm, draftToProfile, sampleLines } from '../../lib/statements/layout-form'
import { matchesProfile, validateCellProfile, type Run } from '../../lib/statements/cells'

// A different distributor again: numbers start LEFT of their titles (right-aligned), chemist headings in a "CODE - NAME" line, subtotals per chemist.
const t = (x: number, y: number, s: string): Run => ({ x, y, s })
const head: Run[] = [t(5, 800, 'SALES DETAIL REPORT'), t(5, 780, 'Inv No'), t(60, 780, 'Inv Date'), t(130, 780, 'Product'), t(260, 780, 'Qty'), t(320, 780, 'Item Value')]
const line = (y: number, inv: string, d: string, p: string, q: string, v: string): Run[] => [t(5, y, inv), t(60, y, d), t(130, y, p), t(272, y, q), t(296, y, v)]
const page1: Run[] = [...head, t(5, 760, 'AB12 - CITY MEDICALS'), ...line(740, 'S-1', '05/10/26', 'FACE WASH', '2', '1,200.50'), ...line(720, 'S-2', '06/10/26', 'CREAM', '1', '300.00'),
  t(5, 700, 'Total of CITY MEDICALS'), t(296, 700, '1,500.50'),
  t(5, 680, 'CD34 - GREEN CHEMIST'), ...line(660, 'S-3', '07/10/26', 'LOTION', '4', '99.50'), t(5, 640, 'Total of GREEN CHEMIST'), t(296, 640, '99.50'),
  t(5, 620, 'Grand Total'), t(296, 620, '1,600.00')]

describe('column mapping suggestion', () => {
  it('suggests a layout that proves itself against the printed totals, even when numbers start left of their titles', () => {
    const s = suggestDraft([page1])
    expect(s?.proved).toBe(true)
    const d = s!.draft
    expect(d.columns.find(c => c.field === 'value')).toBeTruthy()
    expect(d.chemistMode).toBe('heading')
    expect(d.grand).toBe('^grand\\s*total')
    expect(d.subtotal).toBe('^total\\s+of\\b')
    const r = testDraft([page1], d, 'SALES DETAIL REPORT Inv No Inv Date Product Qty Item Value')
    expect(r.ok).toBe(true)
    if (r.ok) { expect(r.result.rows).toHaveLength(3); expect(r.result.total).toBe(1600); expect(r.detectOk).toBe(true); expect(matchesProfile('Other Report', r.profile)).toBe(false) }
  })
  it('refuses to prove a layout when a printed total disagrees, and says by how much', () => {
    const bad = page1.map(c => (c.s === '1,600.00' ? { ...c, s: '1,700.00' } : c))
    const s = suggestDraft([bad])
    expect(s?.proved).toBe(false)
    const r = testDraft([bad], s!.draft)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/1600\.00.*1700\.00|add to/)
  })
  it('returns nothing for a PDF with no recognisable column titles', () => {
    expect(suggestDraft([[t(5, 700, 'hello'), t(50, 700, 'world')]])).toBeNull()
  })
  it('a form round-trips to a valid layout, and a bad pattern is refused', () => {
    const d = suggestDraft([page1])!.draft
    const raw: Record<string, string> = { name: 'My layout', ncols: String(d.columns.length), value_field: 'value', chemist_mode: d.chemistMode, chemist_pattern: d.chemistPattern, chemist_maxx: String(d.chemistMaxX), subtotal: d.subtotal, grand: d.grand, detect: d.detect.join('\n') }
    d.columns.forEach((c, i) => { raw[`col_${i}_title`] = c.title; raw[`col_${i}_field`] = c.field; raw[`col_${i}_from`] = String(c.from); raw[`col_${i}_to`] = String(c.to) })
    d.checks.forEach((c, j) => { raw[`chk_${j}_field`] = c.field; raw[`chk_${j}_from`] = String(c.from); raw[`chk_${j}_to`] = String(c.to); if (c.below) raw[`chk_${j}_below`] = 'on' })
    const back = draftFromForm(raw)
    expect(validateCellProfile(draftToProfile(back)).ok).toBe(true)
    expect(testDraft([page1], back).ok).toBe(true)
    expect(testDraft([page1], { ...back, grand: '(a+)+$' }).ok).toBe(false)
    expect(testDraft([page1], { ...back, columns: back.columns.map(c => (c.field === 'value' ? { ...c, field: '' as const } : c)) }).ok).toBe(false)
  })
  it('unknown field names and huge column counts in a form are ignored', () => {
    const d = draftFromForm({ ncols: '9999', col_0_field: 'drop table', col_0_from: 'x' })
    expect(d.columns.length).toBeLessThanOrEqual(24)
    expect(d.columns[0].field).toBe('')
  })
  it('shows the first rows with positions', () => {
    const s = sampleLines([page1], 3)
    expect(s).toHaveLength(3)
    expect(s[0].cells[0]).toEqual({ x: 5, s: 'SALES DETAIL REPORT' })
  })
})

import fs from 'node:fs'
describe('a real PDF with right-aligned numbers', () => {
  const f = '/tmp/pdfs/layout-sample.pdf'
  it.skipIf(!fs.existsSync(f))('is suggested, proved and recognised next time', async () => {
    const { pdfToRuns, pdfToText } = await import('../../lib/statements/pdf-read')
    const buf = fs.readFileSync(f)
    const pages = await pdfToRuns(buf), text = await pdfToText(buf)
    const s = suggestDraft(pages)
    expect(s?.proved).toBe(true)
    const r = testDraft(pages, s!.draft, text)
    if (!r.ok) throw new Error(r.reason)
    expect(r.result.rows).toHaveLength(3)
    expect(r.result.total).toBeCloseTo(1600, 2)
    expect(r.detectOk).toBe(true)
  })
})
