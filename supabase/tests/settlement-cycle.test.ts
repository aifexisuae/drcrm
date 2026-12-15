import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fyQuarterOf, isFyQuarter, parseQuarter, recentQuarters } from '@/lib/settlements/calc'

describe('financial-year quarters', () => {
  it('finds the quarter of a date', () => {
    expect(fyQuarterOf('2026-12-14')).toMatchObject({ start: '2026-10-01', end: '2026-12-31' })
    expect(fyQuarterOf('2027-02-10')).toMatchObject({ start: '2027-01-01', end: '2027-03-31' })
    expect(fyQuarterOf('2026-05-01')).toMatchObject({ start: '2026-04-01', end: '2026-06-30' })
    expect(fyQuarterOf('2026-09-30')).toMatchObject({ start: '2026-07-01', end: '2026-09-30' })
  })
  it('labels the financial year', () => {
    expect(fyQuarterOf('2026-12-14')!.label).toContain('Q3 FY26-27')
    expect(fyQuarterOf('2027-02-10')!.label).toContain('Q4 FY26-27')
    expect(fyQuarterOf('2026-04-02')!.label).toContain('Q1 FY26-27')
  })
  it('accepts only a whole quarter', () => {
    expect(isFyQuarter('2026-10-01', '2026-12-31')).toBe(true)
    expect(isFyQuarter('2026-10-01', '2026-12-30')).toBe(false)
    expect(isFyQuarter('2026-01-01', '2026-03-31')).toBe(true)
    expect(isFyQuarter('2026-11-01', '2027-01-31')).toBe(false)
    expect(parseQuarter('2026-07-01|2026-09-30')).toEqual({ start: '2026-07-01', end: '2026-09-30' })
    expect(parseQuarter('2026-07-01|2026-08-31')).toBeNull()
    expect(parseQuarter('')).toBeNull()
  })
  it('lists recent quarters newest first, across the year end', () => {
    const q = recentQuarters('2027-01-20', 3)
    expect(q.map(x => x.start)).toEqual(['2027-01-01', '2026-10-01', '2026-07-01'])
  })
})

describe('settlement cycle wiring', () => {
  const svc = readFileSync('lib/settlements/service.ts', 'utf8')
  const act = readFileSync('app/o/[slug]/settlements/actions.ts', 'utf8')
  it('a quarterly doctor can only be settled for a whole quarter', () => {
    expect(svc).toContain("settlement_cycle === 'quarterly' && !isFyQuarter(o.start, o.end)")
  })
  it('month runs skip quarterly doctors and quarter runs skip monthly doctors', () => {
    expect(act).toContain("(d.settlement_cycle === 'quarterly') !== !!quarter")
  })
  it('the migration is additive with a monthly default', () => {
    const m = readFileSync('supabase/migrations/20260101000058_settlement_cycle.sql', 'utf8')
    expect(m).toContain("default 'monthly'")
    expect(m).not.toMatch(/drop |delete /i)
  })
})

import { resetDatabase, asUserCommit, newUser } from './helpers'
describe('settlement cycle column (database)', () => {
  it('defaults to monthly, accepts quarterly, rejects anything else', async () => {
    const c = await resetDatabase()
    try {
      const u = await newUser(c, 'p@sc.dev')
      await c.query('insert into platform_admins (user_id) values ($1)', [u])
      let o = ''
      await asUserCommit(c, u, async () => { o = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id })
      const d = (await c.query(`insert into doctors (org_id,code,name,country) values ($1,'D1','Dr A','IN') returning id,settlement_cycle`, [o])).rows[0]
      expect(d.settlement_cycle).toBe('monthly')
      await c.query(`update doctors set settlement_cycle='quarterly' where id=$1`, [d.id])
      await expect(c.query(`update doctors set settlement_cycle='yearly' where id=$1`, [d.id])).rejects.toThrow(/settlement_cycle/)
    } finally { await c.end() }
  })
})

describe('period picker (screen)', () => {
  const page = readFileSync('app/o/[slug]/settlements/page.tsx', 'utf8')
  const pick = readFileSync('components/PeriodPicker.tsx', 'utf8')
  const act = readFileSync('app/o/[slug]/settlements/actions.ts', 'utf8')
  it('both forms use the Monthly / Quarterly picker', () => {
    expect(page.match(/<PeriodPicker /g)?.length).toBe(2)
  })
  it('only the chosen picker is submitted', () => {
    expect(pick).toContain("mode === 'm'")
    expect(pick).toContain('name="month"')
    expect(pick).toContain('name="quarter"')
  })
  it('the AI review pack accepts a quarter too', () => {
    expect(act).toContain('parseQuarter(raw.quarter) ?? (raw.month')
  })
})
