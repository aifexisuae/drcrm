import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, newUser } from './helpers'

// Reports and dashboard figures are added up by the database (migration 28) and respect row level security.
let c: Client
const U: Record<string, string> = {}
let org = '', org2 = '', dist = '', file = '', doc = '', ph1 = '', ph2 = ''
const q = (sql: string, p: unknown[] = []) => c.query(sql, p)
const line = (n: number, o: { type?: string; status: string; value: number; date: string }) =>
  q(`insert into statement_lines (org_id,file_id,distributor_id,line_no,doc_type,invoice_ref,txn_date,pharmacy_name_raw,value,currency,match_status,dedupe_key)
     values ($1,$2,$3,$4,$5,$6,$7,'X',$8,'INR',$9,$10)`, [org, file, dist, n, o.type ?? 'invoice', 'R' + n, o.date, o.value, o.status, 'k' + n])

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'admin', 'other']) U[n] = await newUser(c, `${n}@ra.dev`)
  await q('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await q(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id
    org2 = (await q(`select platform_create_organization('Other','other','IN','INR') id`)).rows[0].id
    await q(`select platform_add_member($1,$2,'Org Admin')`, [org, U.admin])
    await q(`select platform_add_member($1,$2,'Org Admin')`, [org2, U.other])
  })
  await asUserCommit(c, U.admin, async () => { await q('select activate_my_memberships()') })
  await asUserCommit(c, U.other, async () => { await q('select activate_my_memberships()') })
  dist = (await q(`insert into distributors (org_id,name,country) values ($1,'RSM Pharma','IN') returning id`, [org])).rows[0].id
  file = (await q(`insert into statement_files (org_id,distributor_id,filename,storage_path,sha256,period_start,period_end) values ($1,$2,'a.csv','p','rasha','2026-10-01','2026-11-30') returning id`, [org, dist])).rows[0].id
  doc = (await q(`insert into doctors (org_id,code,name,country) values ($1,'D1','Dr A','IN') returning id`, [org])).rows[0].id
  ph1 = (await q(`insert into pharmacies (org_id,code,registered_name,country) values ($1,'P1','One','IN') returning id`, [org])).rows[0].id
  ph2 = (await q(`insert into pharmacies (org_id,code,registered_name,country) values ($1,'P2','Two','IN') returning id`, [org])).rows[0].id
  await q(`insert into doctor_pharmacy_map (org_id,doctor_id,pharmacy_id,status,valid_from) values ($1,$2,$3,'approved','2026-01-01'),($1,$2,$4,'proposed','2026-01-01')`, [org, doc, ph1, ph2])
  await line(1, { status: 'matched', value: 100, date: '2026-10-05' })
  await line(2, { status: 'matched', type: 'credit_note', value: -10, date: '2026-10-20' })
  await line(3, { status: 'floating', value: 20, date: '2026-10-21' })
  await line(4, { status: 'exception', value: 5, date: '2026-10-22' })
  await line(5, { status: 'matched', value: 40, date: '2026-11-02' })
  await line(6, { status: 'matched', value: 999, date: '2025-01-02' })   // outside the period
})
afterAll(async () => { await c.end() })

describe('report aggregates', () => {
  it('adds distributor business up by month, as the app used to in code', async () => {
    const r = await asUser(c, U.admin, async () => (await q(`select * from report_distributor_months($1,'2026-01-01','2026-12-31') order by month`, [org])).rows)
    expect(r).toHaveLength(2)
    expect(r[0]).toMatchObject({ month: '2026-10', name: 'RSM Pharma' })
    expect(Number(r[0].lines)).toBe(4)
    expect(Number(r[0].invoiced)).toBe(125)
    expect(Number(r[0].returns)).toBe(10)
    expect(Number(r[0].net)).toBe(115)
    expect(Number(r[0].unmatched)).toBe(5)
    expect(Number(r[0].floating)).toBe(20)
    expect(Number(r[1].net)).toBe(40)
  })
  it('counts only chemists with an approved doctor link', async () => {
    const n = await asUser(c, U.admin, async () => (await q(`select report_mapped_pharmacies($1) n`, [org])).rows[0].n)
    expect(Number(n)).toBe(1)
  })
  it('another organisation sees nothing of this one', async () => {
    const r = await asUser(c, U.other, async () => ({
      d: (await q(`select * from report_distributor_months($1,'2026-01-01','2026-12-31')`, [org])).rows,
      m: (await q(`select report_mapped_pharmacies($1) n`, [org])).rows[0].n,
      b: (await q(`select * from report_advance_balances($1)`, [org])).rows,
    }))
    expect(r.d).toHaveLength(0)
    expect(Number(r.m)).toBe(0)
    expect(r.b).toHaveLength(0)
  })
})
