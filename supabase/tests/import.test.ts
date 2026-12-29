import { describe, it, expect } from 'vitest'
import { parseTable, parseDay, templateCsv, nextCodes } from '../../lib/import/rows'
import { parseCsv } from '../../lib/statements/parse'

describe('bulk import parsing', () => {
  it('the downloadable template parses back as a valid file', () => {
    for (const k of ['doctors', 'pharmacies', 'mappings'] as const) {
      const p = parseTable(k, parseCsv(templateCsv(k)))
      expect(p.fatal).toBeUndefined()
      expect(p.errors).toEqual([])
      expect(p.rows).toHaveLength(1)
    }
  })
  it('the template headers (with their hints) map to every column', () => {
    const p = parseTable('pharmacies', parseCsv(templateCsv('pharmacies')))
    expect(p.rows[0].v.aliases).toMatch(/Alnoor/)
    expect(p.rows[0].v.tax_id).toBe('100123456700003')
    expect(parseTable('doctors', parseCsv(templateCsv('doctors'))).rows[0].v.asm_email).toBe('asm@company.com')
    expect(templateCsv('doctors')).not.toMatch(/MR name|MR email/)   // the old MR columns are no longer offered, but old files with them still load
  })
  it('finds the header below a title row and accepts alternate column names', () => {
    const t = [['Pharmacy master'], [], ['Pharmacy Name', 'GSTIN', 'Other names'], ['Al Noor Pharmacy', '29ABCDE1234F1Z5', 'Alnoor; Al-Noor']]
    const p = parseTable('pharmacies', t)
    expect(p.rows[0].v.registered_name).toBe('Al Noor Pharmacy')
    expect(p.rows[0].v.tax_id).toBe('29ABCDE1234F1Z5')
    expect(p.rows[0].v.aliases).toBe('Alnoor; Al-Noor')
    expect(p.rows[0].row).toBe(4)
  })
  it('reports rows missing required values and skips blank rows', () => {
    const p = parseTable('doctors', [['Doctor code', 'Name', 'Territory', 'HQ/City'], ['D1', 'Dr A', 'X', 'H'], ['D2', '', 'Y', 'H'], ['D3', 'Dr C', 'Y', ''], ['', '', '', '']])
    expect(p.rows).toHaveLength(1)
    expect(p.errors).toEqual([{ row: 3, message: 'Missing Name.' }, { row: 4, message: 'Missing HQ / City.' }])
  })
  it('refuses a file without the required columns', () => {
    expect(parseTable('mappings', [['foo', 'bar']]).fatal).toMatch(/header row/)
  })
  it('parses ISO and day-first dates and rejects impossible ones', () => {
    expect(parseDay('2026-07-01')).toBe('2026-07-01')
    expect(parseDay('01/07/2026')).toBe('2026-07-01')
    expect(parseDay('31/02/2026')).toBeNull()
    expect(parseDay('July')).toBeNull()
  })
  it('generates codes that skip taken ones', () => {
    expect(nextCodes('DR', new Set(['DR-0001', 'DR-0003']), 3)).toEqual(['DR-0002', 'DR-0004', 'DR-0005'])
  })
})
