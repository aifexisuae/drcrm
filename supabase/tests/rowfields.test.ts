import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase } from './helpers'
import { rowFields, parseExpiry } from '../../lib/statements/rowfields'

describe('expiry dates', () => {
  it.each([
    ['31-10-2027', '2027-10-31'], ['2027-10-31', '2027-10-31'], ['31/10/27', '2027-10-31'],
    ['10/2027', '2027-10-31'], ['10-27', '2027-10-31'], ['Oct-27', '2027-10-31'], ['Feb 2028', '2028-02-29'], ['15 Mar 2027', '2027-03-15'],
  ])('%s', (i, o) => expect(parseExpiry(i)).toBe(o))
  it('refuses what is not a date', () => {
    for (const v of ['', 'N/A', '31-13-2027', '32-01-2027', '0/2027', 'soon']) expect(parseExpiry(v)).toBeNull()
  })
})

describe('row fields from what the row said', () => {
  it('reads the Avenues columns', () => {
    const f = rowFields({ ref: 'F-1', raw_amount: '46.08', 'col:Batch No': 'B1', 'col:Free Qty': '0.00', 'col:Scheme %': '0.00', 'col:Rate': '48.00', 'col:Expiry Date': '31-10-2027', 'col:Amount incl. tax': '48.38', 'col:Packing': '30 ML' })
    expect(f).toEqual({ batch_no: 'B1', expiry_date: '2027-10-31', rate: 48, scheme_pct: 0, free_qty: 0, tax_amount: 2.3 })
  })
  it('adds up separate tax columns and ignores tax ids, rates and percentages', () => {
    const f = rowFields({ raw_amount: '100', 'col:CGST': '6.00', 'col:SGST': '6.00', 'col:GST %': '12', 'col:GSTIN': '29ABC', 'col:Tax No': '55', 'col:GST Rate': '12' })
    expect(f.tax_amount).toBe(12)
  })
  it('does not invent a tax when the including-tax amount is not a believable tax on top', () => {
    expect(rowFields({ raw_amount: '100', 'col:Amount incl. tax': '90' }).tax_amount).toBeNull()
    expect(rowFields({ raw_amount: '100', 'col:Amount incl. tax': '250' }).tax_amount).toBeNull()
  })
  it('leaves everything empty when the row has no such columns, and never touches mapped keys', () => {
    expect(rowFields({ ref: 'A', date: '2026-10-01', chemist: 'X', item: 'P', qty: '1', raw_amount: '5' })).toEqual({ batch_no: null, expiry_date: null, rate: null, scheme_pct: null, free_qty: null, tax_amount: null })
    expect(rowFields(null).batch_no).toBeNull()
  })
  it('an unreadable expiry or number stays empty instead of failing the row', () => {
    const f = rowFields({ 'col:Expiry': 'n/a', 'col:Rate': 'abc', 'col:Batch': ' ' })
    expect(f.expiry_date).toBeNull(); expect(f.rate).toBeNull(); expect(f.batch_no).toBeNull()
  })
  it('accepts the other common header spellings', () => {
    const f = rowFields({ 'col:Lot No': 'L9', 'col:EXP': 'Oct-27', 'col:PTR': '10.5', 'col:Bonus Qty': '2', 'col:Scheme': '5' })
    expect(f).toMatchObject({ batch_no: 'L9', expiry_date: '2027-10-31', rate: 10.5, free_qty: 2, scheme_pct: 5 })
  })
})

describe('database', () => {
  let c: Client
  beforeAll(async () => { c = await resetDatabase() })
  afterAll(async () => { await c.end() })
  it('the holding table has exactly the same columns as the real one, because publishing copies them by name', async () => {
    const cols = async (t: string) => (await c.query(`select column_name from information_schema.columns where table_schema='public' and table_name=$1 and column_name <> 'attempt_id' order by column_name`, [t])).rows.map(r => r.column_name)
    const real = await cols('statement_source_rows'), stage = await cols('statement_source_rows_stage')
    expect(stage).toEqual(real)
    for (const k of ['batch_no', 'expiry_date', 'rate', 'scheme_pct', 'free_qty', 'tax_amount']) expect(real).toContain(k)
  })
})
