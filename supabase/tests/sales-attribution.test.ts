import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, newUser } from './helpers'

// Every ledger line is credited to a doctor and (when linked) an MR, without changing the ledger itself.
let c: Client
let org = '', dist = '', file = '', admin = ''
const ids: Record<string, string> = {}
const q = (sql: string, p: unknown[] = []) => c.query(sql, p)
let n = 0
const line = (o: { pharmacy?: string | null; product?: string | null; date: string; value: number; status?: string }) =>
  q(`insert into statement_lines (org_id,file_id,distributor_id,line_no,doc_type,invoice_ref,txn_date,pharmacy_name_raw,value,quantity,currency,pharmacy_id,product_id,match_status,dedupe_key)
     values ($1,$2,$3,$4,'invoice',$5,$6,'X',$7,1,'INR',$8,$9,$10,$11)`, [org, file, dist, ++n, 'R' + n, o.date, o.value, o.pharmacy ?? null, o.product ?? null, o.status ?? 'matched', 'k' + n])
const attr = (value: number) => asUser(c, admin, async () => (await q(`select attribution, mr_id, doctor_id from sales_attribution where value=$1`, [value])).rows[0])

beforeAll(async () => {
  c = await resetDatabase()
  const u = await newUser(c, 'p@attr.dev')
  await q('insert into platform_admins (user_id) values ($1)', [u])
  admin = await newUser(c, 'a@attr.dev')
  await asUserCommit(c, u, async () => { org = (await q(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id; await q(`select platform_add_member($1,$2,'Org Admin')`, [org, admin]) })
  await asUserCommit(c, admin, async () => { await q('select activate_my_memberships()') })
  dist = (await q(`insert into distributors (org_id,name,country) values ($1,'RSM','IN') returning id`, [org])).rows[0].id
  file = (await q(`insert into statement_files (org_id,distributor_id,filename,storage_path,sha256,period_start,period_end) values ($1,$2,'a.csv','p','attrsha','2026-10-01','2026-12-31') returning id`, [org, dist])).rows[0].id
  const ins = async (name: string, sql: string, p: unknown[]) => { ids[name] = (await q(sql, [org, ...p])).rows[0].id }
  await ins('drK', `insert into doctors (org_id,code,name,country) values ($1,'D1','Dr Kumar','IN') returning id`, [])
  await ins('drL', `insert into doctors (org_id,code,name,country) values ($1,'D2','Dr Lal','IN') returning id`, [])
  await ins('pA', `insert into products (org_id,code,name) values ($1,'PA','Product A') returning id`, [])
  await ins('pB', `insert into products (org_id,code,name) values ($1,'PB','Product B') returning id`, [])
  await ins('m1', `insert into mrs (org_id,code,name) values ($1,'MR1','One') returning id`, [])
  await ins('m3', `insert into mrs (org_id,code,name) values ($1,'MR3','Three') returning id`, [])
  await ins('chem', `insert into pharmacies (org_id,code,registered_name,country) values ($1,'C1','City Medicals','IN') returning id`, [])
  await ins('shared', `insert into pharmacies (org_id,code,registered_name,country) values ($1,'C2','Shared Chemist','IN') returning id`, [])
  await q(`insert into doctor_pharmacy_map (org_id,doctor_id,pharmacy_id,status,valid_from) values ($1,$2,$3,'approved','2026-01-01')`, [org, ids.drK, ids.chem])
  await q(`insert into doctor_pharmacy_map (org_id,doctor_id,pharmacy_id,status,valid_from) values ($1,$2,$3,'approved','2026-01-01'),($1,$4,$3,'approved','2026-01-01')`, [org, ids.drK, ids.shared, ids.drL])
  // Dr Kumar: MR1 handles Product A, MR3 handles Product B (allowed)
  await q(`insert into product_mrs (org_id,product_id,mr_id,valid_from) values ($1,$2,$3,'2026-01-01'),($1,$4,$5,'2026-01-01')`, [org, ids.pA, ids.m1, ids.pB, ids.m3])
  await q(`insert into doctor_mrs (org_id,doctor_id,mr_id,valid_from) values ($1,$2,$3,'2026-01-01'),($1,$2,$4,'2026-01-01')`, [org, ids.drK, ids.m1, ids.m3])
  await line({ pharmacy: ids.chem, product: ids.pA, date: '2026-10-10', value: 100 })   // R1 -> MR1
  await line({ pharmacy: ids.chem, product: ids.pB, date: '2026-10-10', value: 50 })    // R2 -> MR3
  await q(`insert into products (org_id,code,name) values ($1,'PC','Product C')`, [org])
  const pc = (await q(`select id from products where code='PC' and org_id=$1`, [org])).rows[0].id
  await line({ pharmacy: ids.chem, product: pc, date: '2026-10-10', value: 20 })        // R3 -> doctor but no MR for Product C
  await line({ pharmacy: ids.shared, product: ids.pA, date: '2026-10-10', value: 10 })  // R4 -> two doctors
  await line({ pharmacy: null, product: ids.pA, date: '2026-10-10', value: 5, status: 'floating' }) // R5 floating
  await line({ pharmacy: ids.chem, product: ids.pA, date: '2026-12-10', value: 7 })     // R6 after handover
  // handover: MR1 stops Product A on 30 Nov; MR3 takes it from 1 Dec (Dr Kumar keeps both MRs)
  await q(`update product_mrs set valid_to='2026-11-30' where product_id=$1 and mr_id=$2`, [ids.pA, ids.m1])
  await q(`insert into product_mrs (org_id,product_id,mr_id,valid_from) values ($1,$2,$3,'2026-12-01')`, [org, ids.pA, ids.m3])
})
afterAll(async () => { await c.end() })

describe('sales attribution', () => {
  it('credits a sale to the doctor and the MR linked to both doctor and product', async () => {
    expect(await attr(100)).toMatchObject({ attribution: 'mr_attributed', mr_id: ids.m1, doctor_id: ids.drK })
    expect(await attr(50)).toMatchObject({ attribution: 'mr_attributed', mr_id: ids.m3, doctor_id: ids.drK })
  })
  it('a sale whose product has no MR for the doctor is MR-unallocated and the doctor is still credited', async () => {
    expect(await attr(20)).toMatchObject({ attribution: 'mr_unallocated', mr_id: null, doctor_id: ids.drK })
  })
  it('a chemist mapped to two doctors is shared and excluded from MR totals; floating stays floating', async () => {
    expect((await attr(10)).attribution).toBe('shared_chemist')
    expect((await attr(5)).attribution).toBe('floating')
  })
  it('keeps history: before the handover the old MR, after it the new MR', async () => {
    expect((await attr(100)).mr_id).toBe(ids.m1)
    expect((await attr(7)).mr_id).toBe(ids.m3)
  })
  it('the groups add up to the whole ledger', async () => {
    const { g, l } = await asUser(c, admin, async () => ({ g: (await q(`select sum(value) v, sum(lines) l from attribution_totals($1)`, [org])).rows[0], l: (await q(`select sum(value) v, count(*) l from sales_ledger where org_id=$1`, [org])).rows[0] }))
    expect(Number(g.v)).toBe(Number(l.v)); expect(Number(g.l)).toBe(Number(l.l))
  })
  it('lists MR-unallocated by doctor and product', async () => {
    const r = await asUser(c, admin, async () => (await q(`select * from mr_unallocated_summary($1)`, [org])).rows)
    expect(r).toHaveLength(1); expect(r[0]).toMatchObject({ doctor_id: ids.drK, lines: '1' })
  })
})

describe('attribution never touches sales or commission', () => {
  it('the migration only adds a view and functions, and changes no existing table, view, settlement or commission rule', async () => {
    const { readFileSync } = await import('node:fs')
    const sql = readFileSync('supabase/migrations/20260101000066_sales_attribution.sql', 'utf8').replace(/--.*$/gm, '')
    expect(sql).not.toMatch(/\b(alter table|drop |delete from|update public|insert into|truncate)/i)
    expect(sql).not.toMatch(/settlement|replace view public\.sales_ledger|alter view/i)
  })
})
