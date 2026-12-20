import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { planDoctors, type ExistingDoctor } from '../../lib/import/doctors-plan'
import { parseTable, templateCsv } from '../../lib/import/rows'
import { parseCsv } from '../../lib/statements/parse'

const existing: ExistingDoctor[] = [
  { id: 'id-1', code: 'A03234', name: 'Dr Jasavaroyan', territory: 'Indiranagar', hq: 'BENGALURU' },
  { id: 'id-2', code: 'DR-0001', name: 'Dr Old', territory: 'KR Puram', hq: 'BENGALURU' },
]
const terrByKey = new Map([['indiranagar', 'Indiranagar'], ['kr puram', 'KR Puram'], ['zone 1', 'Zone 1'], ['zone 2', 'Zone 2'], ['jayanagar', 'Jayanagar']])
const hqByKey = new Map([['bengaluru', 'BENGALURU'], ['pune', 'Pune']])
const row = (n: number, v: Partial<Record<string, string>>) => ({ row: n, v: { code: '', name: 'Dr X', specialty: '', territory: 'Zone 1', hq: 'Bengaluru', scheme: '', country: '', mr_name: '', cleared_till: '', mr_email: '', asm_email: '', ...v } as Record<string, string> })
const plan = (rows: ReturnType<typeof row>[]) => planDoctors({ rows, existing, terrByKey, hqByKey, userByEmail: new Map([['mr@x.com', 'u1']]), orgId: 'org', orgCountry: 'IN' })

describe('doctors upload: update or create', () => {
  it('a code that exists updates that doctor, with the HQ in the list\'s spelling', () => {
    const p = plan([row(2, { code: 'a03234', name: 'Dr Jasavaroyan K', territory: 'Jayanagar', hq: 'pune' })])
    expect(p.errors).toEqual([]); expect(p.creates).toHaveLength(0)
    expect(p.updates).toEqual([{ row: 2, id: 'id-1', patch: { name: 'Dr Jasavaroyan K', territory: 'Jayanagar', hq: 'Pune' } }])
  })
  it('empty cells never wipe an existing value; filled ones are written', () => {
    const p = plan([row(2, { code: 'A03234', specialty: 'Dermatology', mr_email: 'mr@x.com' })])
    expect(Object.keys(p.updates[0].patch).sort()).toEqual(['hq', 'mr_user_id', 'name', 'specialty', 'territory'])
    expect(p.updates[0].patch.mr_user_id).toBe('u1')
  })
  it('a code that is not found creates a doctor with that code', () => {
    const p = plan([row(2, { code: 'NEW-9' })])
    expect(p.updates).toHaveLength(0)
    expect(p.creates[0].rec).toMatchObject({ code: 'NEW-9', org_id: 'org', country: 'IN', hq: 'BENGALURU' })
  })
  it('a blank code creates a doctor with the next running DR-number (after the 2 existing doctors)', () => {
    const p = plan([row(2, { name: 'Dr A' }), row(3, { name: 'Dr B' })])
    expect(p.creates.map(c => c.rec.code)).toEqual(['DR-0003', 'DR-0004'])
  })
  it('a blank-code row that matches an existing doctor (name, territory, HQ) is skipped, not duplicated', () => {
    const p = plan([row(2, { name: 'dr  jasavaroyan', territory: 'indiranagar', hq: 'BENGALURU' })])
    expect(p.creates).toHaveLength(0)
    expect(p.errors[0].message).toMatch(/already exists.*doctor code/)
  })
  it('the same row twice in one file creates only one, and a repeated code is refused', () => {
    expect(plan([row(2, { name: 'Dr Z' }), row(3, { name: 'Dr Z' })]).creates).toHaveLength(1)
    const p = plan([row(2, { code: 'DR-0001' }), row(3, { code: 'dr-0001' })])
    expect(p.updates).toHaveLength(1); expect(p.errors[0].row).toBe(3)
  })
  it('an HQ that is not in the list is refused; an unknown MR or ASM email is not validated (row still imported)', () => {
    expect(plan([row(2, { hq: 'Mumbai' })]).errors[0].message).toMatch(/not in the HQ \/ Cities list/)
    { const r = plan([row(2, { mr_email: 'nobody@x.com', asm_email: 'nobody2@x.com' })]); expect(r.errors).toEqual([]); expect(r.creates).toHaveLength(1); expect(r.creates[0].rec).not.toHaveProperty('mr_user_id') }
  })
  it('the template has a blank code, and a file needs no code column to be accepted', () => {
    const p = parseTable('doctors', parseCsv(templateCsv('doctors')))
    expect(p.errors).toEqual([]); expect(p.rows[0].v.code).toBe('')
    expect(parseTable('doctors', [['Name', 'Territory', 'HQ'], ['Dr A', 'Z', 'Pune']]).rows).toHaveLength(1)
  })
})

describe('doctor codes are a running number', () => {
  it('continues from the highest DR- number or the doctor count, whichever is higher, and never reuses a number', async () => {
    const { runningCodes } = await import('../../lib/import/rows')
    // 841 doctors with their own codes (none DR-): the next ones follow the count, like the Add doctor form
    expect(runningCodes('DR', ['OTB29682', 'PDB27494'], 841, 2)).toEqual(['DR-0842', 'DR-0843'])
    // highest DR number wins when it is above the count; gaps are not refilled
    expect(runningCodes('DR', ['DR-0001', 'DR-0050', 'x'], 3, 2)).toEqual(['DR-0051', 'DR-0052'])
    // case-insensitive, and an empty list starts at 1
    expect(runningCodes('DR', ['dr-0007'], 0, 1)).toEqual(['DR-0008']); expect(runningCodes('DR', [], 0, 1)).toEqual(['DR-0001'])
    expect(readFileSync('app/o/[slug]/doctors/actions.ts', 'utf8')).toContain("runningCodes('DR'")
  })
})

describe('doctor import checks Territory against the list', () => {
  it('rejects a territory that is not in the list and stores the list spelling otherwise', () => {
    const bad = plan([row(2, { territory: 'Nowhere' })])
    expect(bad.errors[0].message).toMatch(/not in the Territories list/)
    const ok = plan([row(3, { territory: 'zone 2' })])
    expect(ok.errors).toEqual([])
    expect(ok.creates[0].rec.territory).toBe('Zone 2')
  })
})
