import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { parseTable, templateCsv, SPECS } from '../../lib/import/rows'
import { parseCsv } from '../../lib/statements/parse'

describe('doctor HQ / City', () => {
  it('migration only adds a nullable column', () => {
    const sql = readFileSync('supabase/migrations/20260101000049_doctor_hq.sql', 'utf8')
    expect(sql).toMatch(/add column if not exists hq text/)
    expect(sql).not.toMatch(/not null|drop\s|delete from/i)
  })
  it('Territory and HQ / City are both required, and the template carries both', () => {
    const req = SPECS.doctors.columns.filter(c => c.required).map(c => c.key)
    expect(req).toEqual(expect.arrayContaining(['territory', 'hq']))
    expect(templateCsv('doctors').split('\r\n')[0]).toMatch(/Territory,HQ \/ City/)
    const p = parseTable('doctors', parseCsv(templateCsv('doctors')))
    expect(p.errors).toEqual([])
    expect(p.rows[0].v.hq).toBe('Bengaluru')
  })
  it('accepts HQ, HQ/City and City as the column name', () => {
    for (const h of ['HQ', 'HQ/City', 'HQ / City', 'City', 'Headquarters']) {
      const p = parseTable('doctors', [['Doctor code', 'Name', 'Territory', h], ['D1', 'Dr A', 'Zone 1', 'Pune']])
      expect(p.errors, h).toEqual([])
      expect(p.rows[0].v.hq, h).toBe('Pune')
    }
  })
  it('rejects a doctor row with no Territory or no HQ', () => {
    const p = parseTable('doctors', [['Doctor code', 'Name', 'Territory', 'HQ'], ['D1', 'Dr A', '', 'Pune'], ['D2', 'Dr B', 'Z', '']])
    expect(p.rows).toHaveLength(0)
    expect(p.errors.map(e => e.message)).toEqual(['Missing Territory.', 'Missing HQ / City.'])
  })
  it('a file with no HQ column is refused with a clear message', () => {
    expect(parseTable('doctors', [['Doctor code', 'Name', 'Territory'], ['D1', 'Dr A', 'Z']]).fatal).toMatch(/HQ \/ City/)
  })
})

describe('doctors list HQ filter', () => {
  it('has an HQ / City filter that searches live and is kept in the paging links', () => {
    const page = readFileSync('app/o/[slug]/doctors/page.tsx', 'utf8')
    expect(page).toContain("dq = dq.eq('hq', hq)")
    expect(page).toContain('hqs={hqs}')
    expect(page).toContain('hq=${encodeURIComponent(hq)}')
    expect(readFileSync('components/LiveFilters.tsx', 'utf8')).toContain('aria-label="HQ / City"')
  })
})

describe('filter row does not shift', () => {
  it('the Clear button always keeps its space and the Searching note is out of the layout', () => {
    for (const f of ['components/LiveFilters.tsx', 'components/LiveSearch.tsx']) {
      const s = readFileSync(f, 'utf8')
      expect(s).toContain("visibility:")
      expect(s).toMatch(/position: 'absolute'/)
    }
  })
})
