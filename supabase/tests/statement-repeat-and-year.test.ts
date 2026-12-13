import { describe, expect, it } from 'vitest'
import { repairYears, unifiedToCsv, type URow } from '@/lib/statements/unified'
import { extractLines } from '@/lib/statements/parse'

const row = (o: Partial<URow>): URow => ({ chemist: 'SAI RADHA', product: 'NEMINO BAR', qty: 1, amount: 152.54, invoice_ref: 'INV2', date: '2026-11-30', doc_type: 'invoice', ...o })

describe('repairYears', () => {
  it('corrects a misread year when the day and month fit the period', () => {
    const r = repairYears([row({ date: '2025-11-25' }), row({ date: '2026-11-02' })], '2026-11-01', '2026-11-30')
    expect(r.fixed).toBe(1); expect(r.rows[0].date).toBe('2026-11-25'); expect(r.rows[1].date).toBe('2026-11-02')
  })
  it('leaves a date alone when no year makes it fit', () => {
    const r = repairYears([row({ date: '2026-09-25' })], '2026-11-01', '2026-11-30')
    expect(r.fixed).toBe(0); expect(r.rows[0].date).toBe('2026-09-25')
  })
})

describe('identical lines in one invoice', () => {
  it('keeps both printed lines and stays stable across imports', () => {
    const rows = [row({ invoice_ref: 'INV1', date: '2026-11-02' }), row({}), row({})]
    const a = unifiedToCsv(rows, 'invoice', { periodEnd: '2026-11-30', key: 'ST' }).csv
    const b = unifiedToCsv([...rows], 'invoice', { periodEnd: '2026-11-30', key: 'ST' }).csv
    expect(a).toBe(b)
    const grid = a.trim().split('\r\n').map(l => l.split(','))
    const hdr = grid[0]; const li = hdr.indexOf('Line No')
    const keys = grid.slice(1).map(g => `${g[0]}|${g[li]}`)
    expect(new Set(keys).size).toBe(3)
    const ln = grid.slice(1).map(g => g[li])
    expect(ln[2].endsWith('#2')).toBe(true)
    expect(ln[1].endsWith('#2')).toBe(false)
    void extractLines
  })
})
