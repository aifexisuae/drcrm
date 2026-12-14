import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { toCsv } from '../../lib/csv'
import { parseCsv } from '../../lib/statements/parse'
import { parseTable } from '../../lib/import/rows'
import { checkFileMatchesKind } from '../../lib/import/guard'
import { doctorExport, chemistExport, exportName, DOCTOR_HEAD } from '../../lib/export/rows'

const doc = (o: Partial<Parameters<typeof doctorExport>[0][number]> = {}) => ({ code: 'DR-0001', name: 'Dr A', specialty: 'Cardiology', territory: 'Jayanagar', hq: 'BENGALURU', scheme: '10+2', country: 'IN', mr_name: 'Ravi', cleared_till: '2026-09-30', mr_user_id: 'u1', asm_user_id: null, ...o })

describe('export of doctors and chemists', () => {
  it('doctor rows carry code, HQ and the MR email, and use the import headings', () => {
    const rows = doctorExport([doc(), doc({ code: 'OTB1', name: '=cmd', mr_user_id: null })], new Map([['u1', 'mr@x.com']]))
    expect(rows[0]).toEqual(DOCTOR_HEAD)
    expect(rows[1]).toEqual(['DR-0001', 'Dr A', 'Cardiology', 'Jayanagar', 'BENGALURU', '10+2', 'IN', 'Ravi', '2026-09-30', 'mr@x.com', '', 'Monthly'])
    expect(toCsv(rows)).toContain("'=cmd")   // a name that starts with = can never run as a spreadsheet formula
  })
  it('a quarterly doctor exports as Quarterly and the import reads it back', () => {
    const rows = doctorExport([doc({ settlement_cycle: 'quarterly' })], new Map())
    expect(rows[1][11]).toBe('Quarterly')
    const p = parseTable('doctors', parseCsv(toCsv(rows).replace(/^﻿/, '')))
    expect(p.rows[0].v.settlement_cycle).toBe('Quarterly')
  })
  it('an exported doctors file is accepted by the import: right type, every row is an update by code', () => {
    const csv = toCsv(doctorExport([doc(), doc({ code: 'OTB1', name: 'Dr B' })], new Map()))
    const table = parseCsv(csv.replace(/^﻿/, ''))
    expect(checkFileMatchesKind('doctors', table, 'doctors-2026-12-12.csv')).toEqual({ warnings: [] })
    expect(checkFileMatchesKind('hqs', table, 'doctors-2026-12-12.csv').block).toBeTruthy()
    const p = parseTable('doctors', table)
    expect(p.fatal).toBeUndefined(); expect(p.errors).toEqual([]); expect(p.rows.map(r => r.v.code)).toEqual(['DR-0001', 'OTB1'])
  })
  it('chemist rows list aliases and codes, and the file is accepted as Chemists', () => {
    const rows = chemistExport([{ id: 'p1', code: 'PH-0001', registered_name: 'Al Noor', trading_name: null, address: 'St 4', city: 'Jayanagar', tax_id_type: 'GSTIN', tax_id: '29ABC' }], new Map([['p1', ['Alnoor', 'Al-Noor LLC']]]))
    expect(rows[1]).toEqual(['PH-0001', 'Al Noor', '', 'St 4', 'Jayanagar', 'GSTIN', '29ABC', 'Alnoor; Al-Noor LLC'])
    const table = parseCsv(toCsv(rows).replace(/^﻿/, ''))
    expect(checkFileMatchesKind('pharmacies', table, 'chemists-2026-12-12.csv')).toEqual({ warnings: [] })
    expect(parseTable('pharmacies', table).rows[0].v.aliases).toBe('Alnoor; Al-Noor LLC')
  })
  it('names the file with the date; the routes are read-only, permission-checked and the buttons exist', () => {
    expect(exportName('doctors', new Date('2026-12-12T10:00:00Z'))).toBe('doctors-2026-12-12.csv')
    const d = readFileSync('app/o/[slug]/doctors/export/route.ts', 'utf8'), c = readFileSync('app/o/[slug]/pharmacies/export/route.ts', 'utf8')
    expect(d).toContain("requirePerm(ctx, 'doctors.view')"); expect(c).toContain("requirePerm(ctx, 'pharmacies.view')")
    for (const s of [d, c]) { expect(s).not.toMatch(/\.(insert|update|delete|upsert)\(/); expect(s).toContain('pageAllWaves') }
    expect(readFileSync('app/o/[slug]/doctors/page.tsx', 'utf8')).toContain('/doctors/export')
    expect(readFileSync('app/o/[slug]/pharmacies/page.tsx', 'utf8')).toContain('/pharmacies/export')
    expect(readFileSync('app/o/[slug]/import/page.tsx', 'utf8')).toMatch(/Download current doctors[\s\S]*Download current chemists/)
  })
})
