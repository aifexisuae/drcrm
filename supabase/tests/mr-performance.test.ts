import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, newUser } from './helpers'

let c: Client
let org = '', dist = '', file = '', admin = '', outsider = ''
const ids: Record<string, string> = {}
const q = (sql: string, p: unknown[] = []) => c.query(sql, p)
let n = 0
const line = (o: { pharmacy: string; product: string; date: string; value: number; qty: number; free?: number; doc?: string }) =>
  q(`insert into statement_lines (org_id,file_id,distributor_id,line_no,doc_type,invoice_ref,txn_date,pharmacy_name_raw,value,quantity,free_quantity,currency,pharmacy_id,product_id,match_status,dedupe_key)
     values ($1,$2,$3,$4,$5,$6,$7,'X',$8,$9,$10,'INR',$11,$12,'matched',$13)`, [org, file, dist, ++n, o.doc ?? 'invoice', 'R' + n, o.date, o.value, o.qty, o.free ?? 0, o.pharmacy, o.product, 'k' + n])
const as = <T,>(fn: () => Promise<T>) => asUser(c, admin, fn)

beforeAll(async () => {
  c = await resetDatabase()
  const u = await newUser(c, 'p@perf.dev'); admin = await newUser(c, 'a@perf.dev'); outsider = await newUser(c, 'o@perf.dev')
  await q('insert into platform_admins (user_id) values ($1)', [u])
  await asUserCommit(c, u, async () => { org = (await q(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id; await q(`select platform_add_member($1,$2,'Org Admin')`, [org, admin]) })
  await asUserCommit(c, admin, async () => { await q('select activate_my_memberships()') })
  dist = (await q(`insert into distributors (org_id,name,country) values ($1,'RSM','IN') returning id`, [org])).rows[0].id
  file = (await q(`insert into statement_files (org_id,distributor_id,filename,storage_path,sha256,period_start,period_end) values ($1,$2,'a.csv','p','perfsha','2026-10-01','2026-12-31') returning id`, [org, dist])).rows[0].id
  const ins = async (name: string, sql: string) => { ids[name] = (await q(sql, [org])).rows[0].id }
  await ins('dr', `insert into doctors (org_id,code,name,country,territory) values ($1,'D1','Dr Kumar','IN','Indiranagar') returning id`)
  await ins('pA', `insert into products (org_id,code,name) values ($1,'PA','Product A') returning id`)
  await ins('pB', `insert into products (org_id,code,name) values ($1,'PB','Product B') returning id`)
  await ins('m1', `insert into mrs (org_id,code,name) values ($1,'MR1','One') returning id`)
  await ins('m2', `insert into mrs (org_id,code,name) values ($1,'MR2','Two') returning id`)
  await ins('ph', `insert into pharmacies (org_id,code,registered_name,country) values ($1,'C1','City Medicals','IN') returning id`)
  await q(`insert into doctor_pharmacy_map (org_id,doctor_id,pharmacy_id,status,valid_from) values ($1,$2,$3,'approved','2026-01-01')`, [org, ids.dr, ids.ph])
  await q(`insert into product_mrs (org_id,product_id,mr_id,valid_from) values ($1,$2,$3,'2026-01-01')`, [org, ids.pA, ids.m1])
  await q(`insert into doctor_mrs (org_id,doctor_id,mr_id,valid_from) values ($1,$2,$3,'2026-01-01')`, [org, ids.dr, ids.m1])
  // MR1 sells Product A: Oct 100 (qty 10, 2 free), Nov 200 (qty 20), Nov return -30 (qty -3). Product B has no MR -> unallocated, never counted.
  await line({ pharmacy: ids.ph, product: ids.pA, date: '2026-10-10', value: 100, qty: 10, free: 2 })
  await line({ pharmacy: ids.ph, product: ids.pA, date: '2026-11-10', value: 200, qty: 20 })
  await line({ pharmacy: ids.ph, product: ids.pA, date: '2026-11-20', value: -30, qty: -3, doc: 'return' })
  await line({ pharmacy: ids.ph, product: ids.pB, date: '2026-11-10', value: 999, qty: 99 })
  await q(`insert into mr_targets (org_id,mr_id,product_id,month,target_value) values ($1,$2,$3,'2026-10-01',150),($1,$2,$3,'2026-11-01',150)`, [org, ids.m1, ids.pA])
})
afterAll(async () => { await c.end() })

describe('MR performance', () => {
  it('totals only MR-attributed sales, net of returns, with the target for the same months', async () => {
    const r = await as(async () => (await q(`select * from mr_performance($1,'2026-10-01','2026-11-30')`, [org])).rows)
    const m1 = r.find(x => x.mr_id === ids.m1)
    expect(Number(m1.value)).toBe(270)           // 100 + 200 - 30; Product B (999) is MR-unallocated and left out
    expect(Number(m1.quantity)).toBe(27)         // 10 + 20 - 3, free quantity off
    expect(Number(m1.target_value)).toBe(300)
    expect(Number(m1.last_month_value)).toBe(170); expect(Number(m1.prev_month_value)).toBe(100)
    expect(r.find(x => x.mr_id === ids.m2)).toMatchObject({ value: '0' })   // active MR with no sales still listed
  })
  it('switches: free quantity can be counted, returns can be left out', async () => {
    const r = await as(async () => (await q(`select * from mr_performance($1,'2026-10-01','2026-11-30',null,true,false)`, [org])).rows.find(x => x.mr_id === ids.m1))
    expect(Number(r.quantity)).toBe(32)          // 10 + 2 free + 20, return left out
    expect(Number(r.value)).toBe(300)
  })
  it('gives month by month figures, and the breakdowns', async () => {
    const mo = await as(async () => (await q(`select * from mr_performance_months($1,'2026-10-01','2026-12-31',$2)`, [org, ids.m1])).rows)
    expect(mo.map(x => [String(x.month.toISOString?.() ?? x.month).slice(0, 7), Number(x.value)])).toEqual([['2026-10', 100], ['2026-11', 170]])
    const doc = await as(async () => (await q(`select * from mr_performance_breakdown($1,$2,'2026-10-01','2026-12-31','doctor')`, [org, ids.m1])).rows)
    expect(doc).toHaveLength(1); expect(doc[0]).toMatchObject({ label: 'Dr Kumar', extra: 'Indiranagar' }); expect(Number(doc[0].value)).toBe(270)
    for (const dim of ['product', 'territory', 'chemist', 'distributor']) {
      const b = await as(async () => (await q(`select * from mr_performance_breakdown($1,$2,'2026-10-01','2026-12-31',$3)`, [org, ids.m1, dim])).rows)
      expect(Number(b[0].value), dim).toBe(270)
    }
  })
  it('compares target against actual by product', async () => {
    const t = await as(async () => (await q(`select * from mr_target_vs_actual($1,$2,'2026-10-01','2026-11-30')`, [org, ids.m1])).rows)
    expect(t).toHaveLength(1); expect(t[0]).toMatchObject({ product_name: 'Product A' }); expect(Number(t[0].target_value)).toBe(300); expect(Number(t[0].actual_value)).toBe(270)
  })
  it('is refused for someone outside the organisation, and a target needs a value or a quantity', async () => {
    await expect(asUser(c, outsider, async () => q(`select * from mr_performance($1,'2026-10-01','2026-11-30')`, [org]))).rejects.toThrow(/forbidden/)
    await expect(q(`insert into mr_targets (org_id,mr_id,product_id,month) values ($1,$2,$3,'2026-12-01')`, [org, ids.m1, ids.pA])).rejects.toThrow()
    await expect(q(`insert into mr_targets (org_id,mr_id,product_id,month,target_value) values ($1,$2,$3,'2026-12-15',5)`, [org, ids.m1, ids.pA])).rejects.toThrow()
  })
})
