import { describe, it, expect } from 'vitest'
import { analyse, chemistCandidates, chemistScore } from '../../lib/statements/review'
import { planSave } from '../../lib/statements/review-save'
import { matchExact, buildIndex } from '../../lib/statements/match'

const ph = (id: string, name: string, address: string | null = null) => ({ id, registered_name: name, trading_name: null, tax_id: null, active: true, address })
const master = [ph('a', 'Ganesh Medicals', 'Rajajinagar Bangalore'), ph('b', 'Ganesh Medicals', 'Bazaar Street Hosur'), ph('c', 'Sri Ram Medicals'), ph('d', 'Prasad Pharma')]

describe('chemist scoring', () => {
  it('finds the master name at the start of a printed name with the address glued on', () => {
    expect(chemistScore('SRI RAM MEDICALS JAYANAGAR 104522', master[2])).toMatchObject({ why: 'name found at the start' })
  })
  it('lets the address tell same-name shops apart', () => {
    const c = chemistCandidates(master, 'GANESH MEDICALS RAJAJINAGAR 004056')
    expect(c[0].id).toBe('a')
  })
  it('never calls a merely similar name better than 88%', () => {
    const c = chemistCandidates(master, 'PRASAD MEDICALS BASAVANAGUDI 033209')
    expect(c[0].score).toBeLessThanOrEqual(88)
    expect(c[0].strong).toBeFalsy()
  })
  it('does not preselect when two shops fit equally', () => {
    const c = chemistCandidates([ph('a', 'Ganesh Medicals'), ph('b', 'Ganesh Medicals')], 'GANESH MEDICALS 111111')
    expect(c[0].strong).toBeFalsy()
  })
})

describe('exact matching', () => {
  it('matches by the distributor code without any fuzzy search', () => {
    const idx = buildIndex(master, [], [{ distributor_id: 'D', pharmacy_id: 'c', distributor_code: '104522' }])
    expect(matchExact(idx, 'WHATEVER 104522', null, null, 'D')).toMatchObject({ status: 'matched', pharmacyId: 'c', method: 'code' })
    expect(matchExact(idx, 'Something else 999999', null, null, 'D')).toBeNull()
  })
})

describe('chemist ranking', () => {
  const P = (id: string, name: string) => ({ id, registered_name: name, trading_name: null, tax_id: null, address: null, active: true }) as never
  const masters = [P('a', 'Balaji Medical'), P('b', 'Balaji Medicals'), P('c', 'Balaji Medical Centre')]
  const raw = 'BALAJI MEDICAL CENTER ( M/ LAYOUT ) MAHALAKSHMI LAYOUT 008016'
  it('ranks the longer name that fits above a shorter one that is only its beginning', () => {
    const c = chemistCandidates(masters, raw)
    expect(c[0].name).toBe('Balaji Medical Centre')
    expect(c[0].score).toBeGreaterThan(c.find(x => x.name === 'Balaji Medical')!.score)
  })
  it('treats medical/medicals and center/centre as spelling variants, not as a poor match', () => {
    const c = chemistCandidates(masters, raw)
    expect(c.find(x => x.name === 'Balaji Medicals')!.score).toBeGreaterThan(85)
    expect(c[0].score).toBeGreaterThan(90)
  })
})

describe('analyse', () => {
  const rows = [['Chemist', 'Code', 'Product', 'Qty', 'Value'], ['SRI RAM MEDICALS JAYANAGAR 104522', 'X1', 'MYSTERY', '2', '100'], ['GANESH MEDICALS RAJAJINAGAR 004056', 'X1', 'MYSTERY', '1', '50']]
  const map = { pharmacy_name: 0, product_code: 1, product: 2, sale_qty: 3, value: 4 }
  const base = { rows, headerIdx: 0, map, products: [{ id: 'p1', code: 'F1', name: 'MYSTERY ITEM', pack: null, aliases: [] }], prices: [{ product_id: 'p1', valid_from: '2026-04-01', nrv: 40, ptr: 50 }], periodEnd: '2026-10-31', pharmacies: master, aliases: [], distributorId: 'D', threshold: 85 }
  it('counts chemists and products and proposes matches', () => {
    const a = analyse({ ...base, codes: [{ distributor_id: 'D', pharmacy_id: 'c', distributor_code: '104522' }] })
    expect(a.chemists).toMatchObject({ total: 2, matched: 1, review: 1 })
    expect(a.products.proposals).toHaveLength(1)
    expect(a.products.proposals[0].product?.code).toBe('F1')
  })
  it('lists as matched records only the lines where the chemist AND the product are both matched', () => {
    const a = analyse({ ...base, products: [{ id: 'p9', code: 'F9', name: 'SLC ACNE GEL 30GM', pack: '30g', aliases: ['X1'] }], prices: [{ product_id: 'p9', valid_from: '2026-04-01', nrv: 1, ptr: 50 }], codes: [{ distributor_id: 'D', pharmacy_id: 'c', distributor_code: '104522' }] })
    expect(a.matchedLineCount).toBe(1)                         // the second chemist is not matched, so its line is not a matched record
    expect(a.matchedLines[0]).toMatchObject({ chemistRaw: 'SRI RAM MEDICALS JAYANAGAR 104522', productRaw: 'MYSTERY', qty: 2, value: 100 })
    expect(a.matchedLines[0].product.code).toBe('F9')
    const none = analyse({ ...base, codes: [{ distributor_id: 'D', pharmacy_id: 'c', distributor_code: '104522' }] })   // product unknown: no record is complete
    expect(none.matchedLineCount).toBe(0)
  })
  it('lists products it already recognised, with how, price and size', () => {
    const a = analyse({ ...base, products: [{ id: 'p9', code: 'F9', name: 'SLC ACNE GEL 30GM', pack: '30g', aliases: ['X1'] }], prices: [{ product_id: 'p9', valid_from: '2026-04-01', nrv: 1, ptr: 50 }], codes: [] })
    expect(a.products.known).toBe(1)
    expect(a.products.recognised).toHaveLength(1)
    expect(a.products.recognised[0]).toMatchObject({ by: 'code', priceBand: 'strong', pack: 'none' })
    expect(a.products.recognised[0].product.code).toBe('F9')
  })
  it('puts chemists that need a decision first', () => {
    const a = analyse({ ...base, codes: [] })
    expect(a.chemists.rows[0].status).not.toBe('matched')
  })
})

describe('saving what a person chose', () => {
  const products = [{ id: 'p1', code: 'F1', name: 'SLC ACNE BAR 100g', pack: '100g', aliases: [] as string[] }, { id: 'p2', code: 'F2', name: 'OTHER', pack: null, aliases: ['350032'] }]
  it('adds the printed name and code as aliases, except text another product uses', () => {
    const plan = planSave({ products, productPicks: [{ productId: 'p1', name: 'SLC ACNE BAR', code: '350032' }], chemistPicks: [], codeRows: [], otherCodeOwners: new Map(), aliasOwners: new Map() })
    expect(plan.productAliases).toEqual([{ productId: 'p1', aliases: ['SLC ACNE BAR'] }])
    expect(plan.skipped.join()).toContain('350032')
  })
  it('ties the distributor code and name to the chosen chemist', () => {
    const plan = planSave({ products: [], productPicks: [], chemistPicks: [{ pharmacyId: 'a', raw: 'GANESH MEDICALS RAJAJINAGAR 004056' }], codeRows: [], otherCodeOwners: new Map(), aliasOwners: new Map() })
    expect(plan.codeUpserts).toEqual([{ pharmacyId: 'a', code: '004056' }])
    expect(plan.pharmacyAliases[0].normalized).toBe('ganesh medicals rajajinagar')
  })
  it('never moves a code that belongs to another chemist, nor overwrites a different code', () => {
    const p1 = planSave({ products: [], productPicks: [], chemistPicks: [{ pharmacyId: 'b', raw: 'X 004056' }], codeRows: [], otherCodeOwners: new Map([['004056', 'a']]), aliasOwners: new Map() })
    expect(p1.codeUpserts).toHaveLength(0); expect(p1.skipped[0]).toContain('already belongs')
    const p2 = planSave({ products: [], productPicks: [], chemistPicks: [{ pharmacyId: 'a', raw: 'X 777777' }], codeRows: [{ pharmacy_id: 'a', distributor_code: '004056' }], otherCodeOwners: new Map(), aliasOwners: new Map() })
    expect(p2.codeUpserts).toHaveLength(0)
  })
})
