import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, newUser } from './helpers'

// The sales ledger view: each saved line with a chemist falls in exactly one of three categories, kept up to date by the database.
let c: Client
const U: Record<string, string> = {}
let org = '', org2 = '', dist = '', file = '', docA = '', phLinked = '', phNoDoc = ''
const q = (sql: string, p: unknown[] = []) => c.query(sql, p)
const line = (n: number, o: { status: string; pharmacy?: string | null; name: string; value: number; date?: string }) =>
  q(`insert into statement_lines (org_id,file_id,distributor_id,line_no,doc_type,invoice_ref,txn_date,pharmacy_name_raw,value,currency,pharmacy_id,match_status,dedupe_key)
     values ($1,$2,$3,$4,'invoice',$5,$6,$7,$8,'INR',$9,$10,$11)`, [org, file, dist, n, 'R' + n, o.date ?? '2026-10-15', o.name, o.value, o.pharmacy ?? null, o.status, 'k' + n])
const totals = async (extra: unknown[] = []) => Object.fromEntries((await q(`select * from sales_ledger_totals($1,$2,$3,$4,$5)`, [org, null, null, null, null, ...extra].slice(0, 5))).rows.map(r => [r.category, { lines: Number(r.lines), chemists: Number(r.chemists), value: Number(r.value) }]))

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'admin', 'other']) U[n] = await newUser(c, `${n}@sl.dev`)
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
  file = (await q(`insert into statement_files (org_id,distributor_id,filename,storage_path,sha256,period_start,period_end) values ($1,$2,'a.csv','p','slsha','2026-10-01','2026-10-31') returning id`, [org, dist])).rows[0].id
  docA = (await q(`insert into doctors (org_id,code,name,country) values ($1,'D1','Dr A','IN') returning id`, [org])).rows[0].id
  phLinked = (await q(`insert into pharmacies (org_id,code,registered_name,country) values ($1,'P1','Linked Chemist','IN') returning id`, [org])).rows[0].id
  phNoDoc = (await q(`insert into pharmacies (org_id,code,registered_name,country) values ($1,'P2','Lonely Chemist','IN') returning id`, [org])).rows[0].id
  await q(`insert into doctor_pharmacy_map (org_id,doctor_id,pharmacy_id,status,valid_from) values ($1,$2,$3,'approved','2026-01-01')`, [org, docA, phLinked])
  await line(1, { status: 'matched', pharmacy: phLinked, name: 'LINKED CHEMIST', value: 100 })
  await line(2, { status: 'matched', pharmacy: phLinked, name: 'LINKED CHEMIST', value: 50 })
  await line(3, { status: 'matched', pharmacy: phNoDoc, name: 'LONELY CHEMIST', value: 30 })
  await line(4, { status: 'floating', name: 'UNKNOWN SHOP', value: 20 })
  await line(5, { status: 'floating', name: 'unknown shop ', value: 5 })
  await line(6, { status: 'exception', name: 'DOUBTFUL', value: 999 })
  await line(7, { status: 'excluded', pharmacy: phLinked, name: 'LINKED CHEMIST', value: 888 })
})
afterAll(async () => { await c.end() })

describe('sales ledger categories', () => {
  it('sorts lines into commissionable, no doctor and floating; exceptions and excluded lines are not in the ledger', async () => {
    expect(await totals()).toEqual({
      commissionable: { lines: 2, chemists: 1, value: 150 },
      no_doctor: { lines: 1, chemists: 1, value: 30 },
      floating: { lines: 2, chemists: 1, value: 25 },
    })
  })
  const extraPharmacy = async (code: string, status: string, from: string, n: number) => {
    const ph = (await q(`insert into pharmacies (org_id,code,registered_name,country) values ($1,$2,$2,'IN') returning id`, [org, code])).rows[0].id
    await q(`insert into doctor_pharmacy_map (org_id,doctor_id,pharmacy_id,status,valid_from) values ($1,$2,$3,$4,$5)`, [org, docA, ph, status, from])
    await line(n, { status: 'matched', pharmacy: ph, name: code, value: 1 })
  }
  it('a doctor link that is only proposed, revoked, or not yet in force is not a doctor link', async () => {
    const before = await totals()
    await extraPharmacy('PF', 'approved', '2026-11-01', 20)   // starts after the sale date
    await extraPharmacy('PP', 'proposed', '2026-01-01', 21)
    await extraPharmacy('PR', 'revoked', '2026-01-01', 22)
    const after = await totals()
    expect(after.commissionable).toEqual(before.commissionable)
    expect(after.no_doctor.lines).toBe(before.no_doctor.lines + 3)
  })
  it('linking a doctor moves a line from no doctor to commissionable by itself', async () => {
    const before = await totals()
    await q(`insert into doctor_pharmacy_map (org_id,doctor_id,pharmacy_id,status,valid_from) values ($1,$2,$3,'approved','2026-01-01')`, [org, docA, phNoDoc])
    const after = await totals()
    expect(after.commissionable.lines).toBe(before.commissionable.lines + 1)
    expect(after.no_doctor.lines).toBe(before.no_doctor.lines - 1)
  })
  it('filters by statement file, period and distributor', async () => {
    const r = await q(`select * from sales_ledger_totals($1,'2026-11-01','2026-11-30',null,null)`, [org])
    expect(r.rows).toHaveLength(0)
    const f = await q(`select * from sales_ledger_totals($1,null,null,null,$2)`, [org, file])
    expect(f.rows.reduce((n, x) => n + Number(x.lines), 0)).toBe(8)
  })
  it('a person sees their own organisation only', async () => {
    await asUser(c, U.admin, async () => { expect((await q('select count(*)::int n from sales_ledger')).rows[0].n).toBe(8) })
    await asUser(c, U.other, async () => {
      expect((await q('select count(*)::int n from sales_ledger')).rows[0].n).toBe(0)
      expect((await q(`select * from sales_ledger_totals($1)`, [org])).rows).toHaveLength(0)
    })
  })
})
