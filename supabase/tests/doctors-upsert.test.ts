import { describe, it, expect } from 'vitest'
import { planDoctors, type ExistingDoctor } from '../../lib/import/doctors-plan'
import { parseTable, templateCsv } from '../../lib/import/rows'
import { parseCsv } from '../../lib/statements/parse'

const existing: ExistingDoctor[] = [
  { id: 'id-1', code: 'A03234', name: 'Dr Jasavaroyan', territory: 'Indiranagar', hq: 'BENGALURU' },
  { id: 'id-2', code: 'DR-0001', name: 'Dr Old', territory: 'KR Puram', hq: 'BENGALURU' },
]
const hqByKey = new Map([['bengaluru', 'BENGALURU'], ['pune', 'Pune']])
const row = (n: number, v: Partial<Record<string, string>>) => ({ row: n, v: { code: '', name: 'Dr X', specialty: '', territory: 'Zone 1', hq: 'Bengaluru', scheme: '', country: '', mr_name: '', cleared_till: '', mr_email: '', asm_email: '', ...v } as Record<string, string> })
const plan = (rows: ReturnType<typeof row>[]) => planDoctors({ rows, existing, hqByKey, userByEmail: new Map([['mr@x.com', 'u1']]), orgId: 'org', orgCountry: 'IN' })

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
  it('a blank code creates a doctor with the next free DR-number', () => {
    const p = plan([row(2, { name: 'Dr A' }), row(3, { name: 'Dr B' })])
    expect(p.creates.map(c => c.rec.code)).toEqual(['DR-0002', 'DR-0003'])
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
