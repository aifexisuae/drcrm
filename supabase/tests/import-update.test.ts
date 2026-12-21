import { describe, it, expect } from 'vitest'
import { chemistPatch, linkEndChange } from '@/lib/import/update-plan'
import { mrExport, linkExport, targetExport } from '@/lib/export/mr-rows'
import { parseTable } from '@/lib/import/rows'

const now = { id: 'x', code: 'PH-1', registered_name: 'Al Noor', trading_name: null, address: 'Old St', city: 'Jayanagar', tax_id_type: 'TRN', tax_id: '100' }
const blank = { registered_name: '', trading_name: '', address: '', city: '', tax_id_type: '', tax_id: '' }

describe('chemist update from an edited download', () => {
  it('blank cells change nothing', () => expect(chemistPatch(now, blank)).toEqual({}))
  it('same values change nothing, spacing ignored', () => expect(chemistPatch(now, { ...blank, registered_name: ' Al   Noor ', city: 'Jayanagar' })).toEqual({}))
  it('changes only the cells that differ', () => expect(chemistPatch(now, { ...blank, address: 'New St', trading_name: 'Noor' })).toEqual({ address: 'New St', trading_name: 'Noor' }))
  it('a new tax id keeps the old type when the type is blank', () => expect(chemistPatch(now, { ...blank, tax_id: '200' })).toEqual({ tax_id: '200' }))
  it('a changed type is saved with the id', () => expect(chemistPatch(now, { ...blank, tax_id: '100', tax_id_type: 'GSTIN' })).toEqual({ tax_id_type: 'GSTIN' }))
})

describe('ending a link by re-upload', () => {
  it('blank end date leaves it', () => expect(linkEndChange({ id: 'a', valid_to: null }, null).change).toBe(false))
  it('same end date is no change', () => expect(linkEndChange({ id: 'a', valid_to: '2026-06-30' }, '2026-06-30').change).toBe(false))
  it('a new end date changes it', () => expect(linkEndChange({ id: 'a', valid_to: null }, '2026-06-30')).toEqual({ change: true, valid_to: '2026-06-30' }))
})

describe('downloads read back as uploads', () => {
  const asTable = (rows: unknown[][]) => rows.map(r => r.map(String))
  it('MRs', () => {
    const rows = mrExport([{ id: '1', code: 'MR-1', name: 'Ravi', joined_on: '2026-01-01', left_on: null }], new Map([['1', ['A', 'B']]]))
    const p = parseTable('mrs', asTable(rows)); expect(p.fatal).toBeUndefined(); expect(p.rows[0].v).toMatchObject({ code: 'MR-1', name: 'Ravi', territories: 'A; B', joined_on: '2026-01-01' })
  })
  it('links', () => {
    const rows = linkExport('doctormrs', [{ owner_code: 'DR-1', mr_code: 'MR-1', valid_from: '2026-04-01', valid_to: null }])
    const p = parseTable('doctormrs', asTable(rows)); expect(p.fatal).toBeUndefined(); expect(p.rows[0].v).toMatchObject({ doctor_code: 'DR-1', mr_code: 'MR-1', valid_from: '2026-04-01', valid_to: '' })
  })
  it('targets', () => {
    const rows = targetExport([{ mr_code: 'MR-1', product_code: 'P-1', month: '2026-04-01', target_value: '250000.00', target_qty: null }])
    const p = parseTable('mrtargets', asTable(rows)); expect(p.fatal).toBeUndefined(); expect(p.rows[0].v).toMatchObject({ mr_code: 'MR-1', product_code: 'P-1', month: '2026-04', target_value: '250000.00', target_qty: '' })
  })
})
