import { describe, it, expect } from 'vitest'
import { parseCsv, detectHeaderRow, autoMap, missingRequired, parseDate, parseNumber, parseDocType, extractLines, mapFromSaved, toSavedMap } from '../../lib/statements/parse'
import { addressSimilarity, buildIndex, matchPharmacy, similarity, type Pharmacy } from '../../lib/statements/match'

describe('header recognition', () => {
  it('understands the abbreviations distributors use', () => {
    const m = autoMap(['Inv No', 'Inv Dt', 'Cust Name', 'Amt', 'Txn Type', 'Qty'])
    expect(m).toMatchObject({ invoice_ref: 0, txn_date: 1, pharmacy_name: 2, value: 3, doc_type: 4, quantity: 5 })
  })
})

describe('value parsers', () => {
  it('reads dates in common shapes, day-first by default', () => {
    expect(parseDate('05/08/2026')).toBe('2026-08-05')
    expect(parseDate('05/08/2026', 'mdy')).toBe('2026-05-08')
    expect(parseDate('2026-08-05')).toBe('2026-08-05')
    expect(parseDate('05-Aug-2026')).toBe('2026-08-05')
    expect(parseDate('5 Sept 2026')).toBe('2026-09-05')
    expect(parseDate(46239)).toBe('2026-08-05')
    expect(parseDate(new Date(Date.UTC(2026, 7, 5)))).toBe('2026-08-05')
    expect(parseDate('31/02/2026')).toBeNull()
    expect(parseDate('hello')).toBeNull()
  })
  it('reads numbers with Indian grouping, currency, brackets and CR', () => {
    expect(parseNumber('5,00,000.50')).toBe(500000.5)
    expect(parseNumber('AED 1,200')).toBe(1200)
    expect(parseNumber('(500.00)')).toBe(-500)
    expect(parseNumber('-300')).toBe(-300)
    expect(parseNumber('250 CR')).toBe(-250)
    expect(parseNumber('abc')).toBeNull()
    expect(parseNumber('')).toBeNull()
  })
  it('classifies document types', () => {
    expect(parseDocType('Credit Note', 100)).toBe('credit_note')
    expect(parseDocType('Sales Return', 100)).toBe('return')
    expect(parseDocType('Cancelled', 100)).toBe('cancellation')
    expect(parseDocType('Invoice', 100)).toBe('invoice')
    expect(parseDocType('', -5)).toBe('credit_note')
    expect(parseDocType(undefined, 5)).toBe('invoice')
  })
})

const CSV = `Gulf Med Distribution,,,,
Statement 01-Jul to 30-Sep,,,,
Invoice No,Invoice Date,Customer Name,GSTIN,Product Code,Qty,Net Amount,Type
INV-1,05/08/2026,Al Noor Pharmacy,29ABCDE1234F1Z5,P100,10,"1,00,000.00",Invoice
INV-1,05/08/2026,Al Noor Pharmacy,29ABCDE1234F1Z5,P200,5,"50,000.00",Invoice
INV-2,06/08/2026,Corniche Chemist,,P100,3,30000,Invoice
CN-9,07/08/2026,Al Noor Pharmacy,29ABCDE1234F1Z5,P100,1,"10,000.00",Credit Note
INV-1,05/08/2026,Al Noor Pharmacy,29ABCDE1234F1Z5,P100,10,"1,00,000.00",Invoice
INV-3,not a date,Somebody,,P1,1,5,Invoice
INV-4,10/11/2026,Out Of Period,,P1,1,5,Invoice
,,,,,,,
Grand Total,,,,,,"1,70,000.00",
`
describe('statement extraction', () => {
  const rows = parseCsv(CSV)
  const h = detectHeaderRow(rows)
  const map = autoMap(rows[h])
  it('finds the header below the title lines and maps every column', () => {
    expect(h).toBe(2)
    expect(missingRequired(map)).toEqual([])
    expect(map.invoice_ref).toBe(0); expect(map.txn_date).toBe(1); expect(map.pharmacy_name).toBe(2)
    expect(map.pharmacy_tax_id).toBe(3); expect(map.sku).toBe(4); expect(map.quantity).toBe(5); expect(map.value).toBe(6); expect(map.doc_type).toBe(7)
  })
  const r = extractLines({ rows, headerIdx: h, map, dateOrder: 'dmy', distributorId: 'D1', periodStart: '2026-07-01', periodEnd: '2026-09-30' })
  it('keeps good lines, nets credit notes negative, skips totals', () => {
    expect(r.lines.map(l => l.invoice_ref)).toEqual(['INV-1', 'INV-1', 'INV-2', 'CN-9'])
    expect(r.lines[0].value).toBe(100000)
    expect(r.lines[3].doc_type).toBe('credit_note'); expect(r.lines[3].value).toBe(-10000)
    expect(r.lines.reduce((s, l) => s + l.value, 0)).toBe(170000)
  })
  it('reports duplicates and unusable rows instead of dropping them silently', () => {
    expect(r.duplicates).toHaveLength(1); expect(r.duplicates[0].same).toBe(true)
    expect(r.issues.map(i => i.reason)).toEqual([expect.stringContaining('unreadable date'), expect.stringContaining('outside the statement period')])
    expect(r.outOfPeriod).toBe(1)
  })
  it('a saved map survives column re-ordering', () => {
    const saved = toSavedMap(rows[h], map, 'dmy')
    const reordered = [...rows[h]].reverse()
    const m2 = mapFromSaved(reordered, saved)
    expect(reordered[m2.value!]).toBe('Net Amount'); expect(reordered[m2.pharmacy_name!]).toBe('Customer Name')
  })
})

describe('total rows versus pharmacies whose name starts with "Total"', () => {
  it('skips real footer rows but keeps "Total Care Pharmacy"', () => {
    const rows: unknown[][] = [
      ['Invoice No', 'Date', 'Customer', 'Amount'],
      ['INV-1', '05/08/2026', 'Total Care Pharmacy', '1000'],
      ['INV-2', '06/08/2026', 'Totally Healthy Chemist', '2000'],
      ['Total', '', '', '3000'],
      ['', '', 'Grand Total', '3000'],
    ]
    const map = autoMap(rows[0] as string[])
    const r = extractLines({ rows, headerIdx: 0, map, dateOrder: 'dmy', distributorId: 'D', periodStart: '2026-07-01', periodEnd: '2026-09-30' })
    expect(r.lines.map(l => l.pharmacy_name_raw)).toEqual(['Total Care Pharmacy', 'Totally Healthy Chemist'])
    expect(r.issues).toEqual([])
  })
})

describe('pharmacy matching', () => {
  const ph: Pharmacy[] = [
    { id: 'A', registered_name: 'Al Noor Pharmacy LLC', trading_name: 'Al Noor', tax_id: '29ABCDE1234F1Z5', active: true },
    { id: 'B', registered_name: 'Corniche Chemist', trading_name: null, tax_id: null, active: true },
    { id: 'C', registered_name: 'Sunrise Medical Store', trading_name: null, tax_id: null, active: true },
    { id: 'D', registered_name: 'Old Closed Shop', trading_name: null, tax_id: null, active: false },
  ]
  const idx = buildIndex(ph, [{ pharmacy_id: 'B', normalized: 'corniche med' }])
  it('matches on tax ID first, even when the name differs', () => {
    expect(matchPharmacy(idx, 'AL-NOOR PHARM.', '29 abcde 1234 f1z5', 85)).toMatchObject({ status: 'matched', pharmacyId: 'A', method: 'tax_id' })
  })
  it('matches on exact name or alias, ignoring case and punctuation', () => {
    expect(matchPharmacy(idx, 'CORNICHE  CHEMIST.', null, 85)).toMatchObject({ status: 'matched', pharmacyId: 'B', method: 'alias' })
    expect(matchPharmacy(idx, 'Corniche Med', null, 85)).toMatchObject({ status: 'matched', pharmacyId: 'B' })
  })
  it('accepts a close fuzzy match with its confidence, and sends weaker ones to a person', () => {
    const near = matchPharmacy(idx, 'Sunrise Medical Stores', null, 85)
    expect(near).toMatchObject({ status: 'matched', pharmacyId: 'C', method: 'fuzzy' })
    const weak = matchPharmacy(idx, 'Sunshine Drugs', null, 99)
    expect(weak.status).toBe('exception')
  })
  it('does not match unrelated names, and never matches an inactive pharmacy', () => {
    expect(matchPharmacy(idx, 'Zed Wholesale Traders', null, 85)).toMatchObject({ status: 'exception', kind: 'unmatched' })
    expect(matchPharmacy(idx, 'Old Closed Shop', null, 85).status).toBe('exception')
  })
  it('flags a tax ID that contradicts the name', () => {
    expect(matchPharmacy(idx, 'Corniche Chemist', '29ABCDE1234F1Z5', 85)).toMatchObject({ status: 'exception', kind: 'conflict' })
  })
  it('scores shared distinctive words highly and generic words not at all', () => {
    expect(similarity('Al Noor Pharmacy', 'Al Noor Medical Store')).toBeGreaterThan(85)
    expect(similarity('Green Pharmacy', 'Blue Pharmacy')).toBeLessThan(60)
  })
})

describe('address as a tie-breaker', () => {
  const twins: Pharmacy[] = [
    { id: 'N1', registered_name: 'Al Noor Pharmacy', trading_name: null, tax_id: null, active: true, address: 'Shop 4, Corniche Road, Mumbai 400001' },
    { id: 'N2', registered_name: 'Al Noor Pharmacy', trading_name: null, tax_id: null, active: true, address: '12 Station Road, Pune 411001' },
  ]
  const idx = buildIndex(twins, [])
  it('separates two pharmacies with the same name by address', () => {
    expect(matchPharmacy(idx, 'Al Noor Pharmacy', null, 85, 'Corniche Rd, Mumbai - 400001')).toMatchObject({ status: 'matched', pharmacyId: 'N1', method: 'fuzzy' })
    expect(matchPharmacy(idx, 'Al Noor Pharmacy', null, 85, 'Station Road Pune 411001')).toMatchObject({ status: 'matched', pharmacyId: 'N2' })
  })
  it('still sends the line to a person when there is no address or it fits neither', () => {
    expect(matchPharmacy(idx, 'Al Noor Pharmacy', null, 85)).toMatchObject({ status: 'exception', kind: 'conflict' })
    expect(matchPharmacy(idx, 'Al Noor Pharmacy', null, 85, 'Somewhere Else, Delhi 110001')).toMatchObject({ status: 'exception', kind: 'conflict' })
  })
  it('does not let the address override a clear name match', () => {
    const one = buildIndex([twins[0]], [])
    expect(matchPharmacy(one, 'Al Noor Pharmacy', null, 85, 'Totally different address 999999')).toMatchObject({ status: 'matched', pharmacyId: 'N1', method: 'alias' })
  })
  it('scores the same place high and different PIN codes low', () => {
    expect(addressSimilarity('Shop 4 Corniche Road Mumbai 400001', 'Corniche Rd, Mumbai 400001')).toBeGreaterThanOrEqual(90)
    expect(addressSimilarity('Corniche Road Mumbai 400001', 'Corniche Road Mumbai 400099')).toBeLessThanOrEqual(40)
    expect(addressSimilarity(null, 'x')).toBe(0)
  })
})
