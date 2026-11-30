import { describe, it, expect } from 'vitest'
import { questionMonth, salesFactsText, topics, mentionedDoctors, rankCandidates, monthRange, explainSettlementText, reminderFallback, clip } from '../../lib/ai/assistant-core'

describe('question topics', () => {
  it('spots what the question is about', () => {
    expect(topics("What's waiting for me?").waiting).toBe(true)
    expect(topics('Why can\'t I approve this?').waiting).toBe(true)
    expect(topics('Which advances are outstanding').advances).toBe(true)
    expect(topics('any unmatched lines?').exceptions).toBe(true)
    expect(topics('How is Gulf Med doing, distributor total').distributors).toBe(true)
    expect(topics('hello').waiting).toBe(false)
  })
})

describe('doctor mentions', () => {
  const docs = [{ name: 'Dr Layla Hassan' }, { name: 'Dr Omar Khalid' }, { name: 'Dr Sara Hassan' }]
  it('finds a doctor by full name, ignoring Dr and case', () => {
    expect(mentionedDoctors('why is layla hassan payable low?', docs).map(d => d.name)).toEqual(['Dr Layla Hassan'])
  })
  it('finds a doctor by a distinctive word', () => {
    expect(mentionedDoctors('what about Khalid', docs).map(d => d.name)).toEqual(['Dr Omar Khalid'])
  })
  it('a shared surname returns both, best match first, capped', () => {
    expect(mentionedDoctors('Hassan advances', docs, 1)).toHaveLength(1)
    expect(mentionedDoctors('Hassan advances', docs)).toHaveLength(2)
  })
  it('does not match short words or nothing', () => {
    expect(mentionedDoctors('what is the status', docs)).toEqual([])
  })
})

describe('match candidates', () => {
  const ph = [
    { id: 'p1', code: 'P1', registered_name: 'Al Noor Pharmacy LLC', trading_name: null, tax_id: 'TRN100' },
    { id: 'p2', code: 'P2', registered_name: 'Zam Zam Medical Store', trading_name: 'Zamzam Chemist', tax_id: 'TRN200' },
    { id: 'p3', code: 'P3', registered_name: 'Green Cross Drugs', trading_name: null, tax_id: null },
  ]
  it('a matching tax ID wins outright', () => {
    const c = rankCandidates('Totally Different Name', 'trn 200', ph, [])
    expect(c[0]).toMatchObject({ id: 'p2', score: 100, why: 'Same tax ID' })
  })
  it('ranks by name closeness and uses aliases', () => {
    const c = rankCandidates('Al Noor Pharmacy', null, ph, [])
    expect(c[0].id).toBe('p1')
    const a = rankCandidates('GC Drug House', null, ph, [{ pharmacy_id: 'p3', alias: 'GC Drug House' }])
    expect(a[0]).toMatchObject({ id: 'p3', score: 100 })
  })
  it('offers nothing when nothing is close', () => {
    expect(rankCandidates('Xylophone Traders', null, ph, [])).toEqual([])
  })
})

describe('month range', () => {
  it('parses a month and handles leap February', () => {
    expect(monthRange('2028-02')).toMatchObject({ ym: '2028-02', from: '2028-02-01', to: '2028-02-29' })
    expect(monthRange('2026-11')).toMatchObject({ from: '2026-11-01', to: '2026-11-30', label: 'November 2026' })
  })
  it('falls back to the previous full month on bad input', () => {
    expect(monthRange('nonsense', new Date('2026-11-14T10:00:00Z'))).toMatchObject({ ym: '2026-10', from: '2026-10-01', to: '2026-10-31' })
    expect(monthRange(undefined, new Date('2026-01-05T10:00:00Z'))).toMatchObject({ ym: '2025-12' })
  })
})

describe('fallback text uses only the given numbers', () => {
  const f = { doctor: 'Dr Layla Hassan', periodFrom: '01 Oct 2026', periodTo: '31 Oct 2026', status: 'paid', currency: 'INR', eligible: 100000, percentage: 5, entitlement: 5000, advances: 650, other: 0, adjustments: 0, payable: 4350, ruleBase: 'net', creditNotesDeducted: true, commitmentVersion: 1, ruleVersion: 1 }
  it('explains the payable arithmetic', () => {
    const t = explainSettlementText(f, v => `Rs ${v}`)
    expect(t).toContain('Rs 5000 - Rs 650 - Rs 0 = Rs 4350')
    expect(t).toContain('5%')
    expect(t).toContain('credit notes')
  })
  it('drafts a reminder', () => {
    expect(reminderFallback(['Asha', 'Ravi'], 'Dr Layla Hassan', 'Oct 2026', 'waiting for approval')).toContain('Asha and Ravi')
  })
  it('clips long text', () => { expect(clip('abcdef', 4)).toBe('abc…') })
})


describe('sales questions', () => {
  it('recognises sales topics', () => {
    for (const q of ['How are sales this month?', 'Did we hit target in October?', 'Who are the top chemists?', 'show me growth vs last year', 'which chemists lapsed', 'sales trend'])
      expect(topics(q).sales).toBe(true)
    for (const q of ['hello', "What's waiting for me?", 'explain this settlement'])
      expect(topics(q).sales).toBe(false)
  })
  it('finds the month a question names', () => {
    const now = new Date('2026-11-30T10:00:00Z')
    expect(questionMonth('sales in 2026-09', now)).toBe('2026-09')
    expect(questionMonth('how was last month', now)).toBe('2026-10')
    expect(questionMonth('this month so far', now)).toBe('2026-11')
    expect(questionMonth('October sales', now)).toBe('2026-10')
    expect(questionMonth('sales in december', now)).toBe('2025-12')          // not in the future
    expect(questionMonth('sales in Mar 2025', now)).toBe('2025-03')
    expect(questionMonth('top chemists', now)).toBeNull()
    for (const q of ['are sales declining?', 'market share by chemist', 'novel products sold', 'decide on the sales plan']) expect(questionMonth(q, now)).toBeNull()
    expect(questionMonth('sales in sept', now)).toBe('2026-09')
    expect(questionMonth('I may ask later', now)).toBeNull()
    expect(questionMonth('last month', new Date('2026-01-15T00:00:00Z'))).toBe('2025-12')
  })
  it('hands the model finished figures, with completeness', () => {
    const fmt = (v: number) => `INR ${v}`
    const t = salesFactsText({
      monthLabel: 'November 2026', usedLatest: false,
      o: { net: 330, returns: 50, lines: 3, prev_month: 300, prev_year: 100, ytd: 710, prev_ytd: 100, active_chemists: 2, new_chemists: 1, lapsed_chemists: 2, top10_share: 100, target: 400 },
      trend: [{ label: 'October 2026', net: 300, target: null }, { label: 'November 2026', net: 330, target: 400 }],
      chemists: [{ rank: 1, name: 'Chemist One', value: 500, share: 70.4, abc: 'A' }], chemistsTotal: 4,
      splits: [{ title: 'By distributor, November 2026', rows: [{ label: 'Gulf Med', value: 250, share: 75.8 }] }, { title: 'By product', rows: [] }],
      statements: { overdue: 1, awaiting: 0, failed: 0, received: 2 },
    }, fmt)
    expect(t).toMatch(/Net sales INR 330/); expect(t).toMatch(/change 10\.0%/); expect(t).toMatch(/change 230\.0%/); expect(t).toMatch(/achieved 82\.5%/)
    expect(t).toMatch(/not all in: 1 overdue/); expect(t).toMatch(/1\. Chemist One INR 500 \(70\.4%, class A\)/); expect(t).toMatch(/BY DISTRIBUTOR, NOVEMBER 2026: Gulf Med/)
    expect(t).not.toMatch(/BY PRODUCT/)                                          // empty splits are left out
    const none = salesFactsText({ monthLabel: 'May 2026', usedLatest: true, o: { net: 0, returns: 0, lines: 0, prev_month: 0, prev_year: 0, ytd: 0, prev_ytd: 0, active_chemists: 0, new_chemists: 0, lapsed_chemists: 0, top10_share: 0, target: null }, trend: [], chemists: [], chemistsTotal: 0, splits: [], statements: { overdue: 0, awaiting: 0, failed: 0, received: 0 } }, fmt)
    expect(none).toMatch(/no earlier figure/); expect(none).toMatch(/No sales target/); expect(none).toMatch(/latest month with sales/)
  })
})
