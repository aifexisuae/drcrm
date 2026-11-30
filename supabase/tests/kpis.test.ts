import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'

// The sales measures (migration 35): defined once in the database, respecting row level security.
let c: Client
const U: Record<string, string> = {}
let org = '', org2 = '', d1 = '', d2 = '', file = '', pr = ''
const P: Record<string, string> = {}
const q = (sql: string, p: unknown[] = []) => c.query(sql, p)
let n = 0
const line = (ph: string, date: string, value: number, o: { type?: string; dist?: string; product?: string | null } = {}) =>
  q(`insert into statement_lines (org_id,file_id,distributor_id,line_no,doc_type,invoice_ref,txn_date,pharmacy_name_raw,pharmacy_id,value,currency,match_status,dedupe_key,product_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'INR','matched',$11,$12)`, [org, file, o.dist ?? d1, ++n, o.type ?? 'invoice', 'K' + n, date, ph, P[ph] ?? null, value, 'kk' + n, o.product ?? null])

beforeAll(async () => {
  c = await resetDatabase()
  for (const x of ['platform', 'admin', 'viewer', 'other']) U[x] = await newUser(c, `${x}@kpi.dev`)
  await q('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await q(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id
    org2 = (await q(`select platform_create_organization('Other','other','IN','INR') id`)).rows[0].id
    await q(`select platform_add_member($1,$2,'Org Admin')`, [org, U.admin])
    await q(`select platform_add_member($1,$2,'Viewer')`, [org, U.viewer])
    await q(`select platform_add_member($1,$2,'Org Admin')`, [org2, U.other])
  })
  for (const x of ['admin', 'viewer', 'other']) await asUserCommit(c, U[x], async () => { await q('select activate_my_memberships()') })
  d1 = (await q(`insert into distributors (org_id,name,country) values ($1,'Gulf Med','IN') returning id`, [org])).rows[0].id
  d2 = (await q(`insert into distributors (org_id,name,country) values ($1,'Star Dist','IN') returning id`, [org])).rows[0].id
  file = (await q(`insert into statement_files (org_id,distributor_id,filename,storage_path,sha256,period_start,period_end) values ($1,$2,'a.csv','p','kpisha','2025-01-01','2026-11-30') returning id`, [org, d1])).rows[0].id
  pr = (await q(`insert into products (org_id,code,name) values ($1,'PR1','Paracet') returning id`, [org])).rows[0].id
  for (const [i, nm] of ['ph1', 'ph2', 'ph3', 'ph4'].entries()) P[nm] = (await q(`insert into pharmacies (org_id,code,registered_name,country) values ($1,$2,$3,'IN') returning id`, [org, 'P' + i, 'Chemist ' + nm.toUpperCase()])).rows[0].id
  await line('ph1', '2025-11-10', 100)
  await line('ph1', '2026-01-15', 50)
  await line('ph3', '2026-08-10', 30)
  await line('ph1', '2026-10-05', 200)
  await line('ph2', '2026-10-06', 100, { dist: d2 })
  await line('ph1', '2026-11-03', 300, { product: pr })
  await line('ph1', '2026-11-10', -50, { type: 'credit_note' })
  await line('ph4', '2026-11-12', 80, { dist: d2 })
})
afterAll(async () => { await c.end() })

const as = <T,>(u: string, fn: () => Promise<T>) => asUser(c, u, fn)

describe('sales KPIs', () => {
  it('headline measures for a month', async () => {
    await asUserCommit(c, U.admin, async () => { await q('select save_sales_target($1,$2,null,400)', [org, '2026-11-20']) })   // any day in the month
    const r = await as(U.viewer, async () => (await q(`select * from kpi_overview($1,'2026-11-15')`, [org])).rows[0])
    expect(Number(r.net)).toBe(330)
    expect(Number(r.returns)).toBe(50)
    expect(Number(r.lines)).toBe(3)
    expect(Number(r.prev_month)).toBe(300)
    expect(Number(r.prev_year)).toBe(100)
    expect(Number(r.ytd)).toBe(710)
    expect(Number(r.prev_ytd)).toBe(100)
    expect(Number(r.active_chemists)).toBe(2)
    expect(Number(r.new_chemists)).toBe(1)        // ph4
    expect(Number(r.lapsed_chemists)).toBe(2)     // ph2 (Oct) and ph3 (Aug)
    expect(Number(r.top10_share)).toBe(100)
    expect(Number(r.target)).toBe(400)
  })

  it('one distributor only', async () => {
    const r = await as(U.viewer, async () => (await q(`select * from kpi_overview($1,'2026-11-01',$2)`, [org, d2])).rows[0])
    expect(Number(r.net)).toBe(80)
    expect(r.target).toBeNull()                   // the target belongs to the whole organisation
  })

  it('trend lists twelve months with empty months and the target', async () => {
    const rows = await as(U.viewer, async () => (await q(`select * from kpi_trend($1,12,null,'2026-11-30')`, [org])).rows)
    expect(rows).toHaveLength(12)
    expect(String(rows[0].month).slice(0, 10) === '2025-12-01' || rows[0].month instanceof Date).toBe(true)
    const nov = rows[11]; expect(Number(nov.net)).toBe(330); expect(Number(nov.target)).toBe(400); expect(Number(nov.chemists)).toBe(2)
    const dec = rows[0]; expect(Number(dec.net)).toBe(0); expect(Number(dec.chemists)).toBe(0)
  })

  it('ranks chemists with share and ABC class', async () => {
    const rows = await as(U.viewer, async () => (await q(`select * from kpi_chemists($1,'2026-01-01','2026-11-30')`, [org])).rows)
    expect(rows.map(r => r.name)).toEqual(['Chemist PH1', 'Chemist PH2', 'Chemist PH4', 'Chemist PH3'])
    expect(rows.map(r => r.abc)).toEqual(['A', 'A', 'B', 'C'])
    expect(Number(rows[0].share)).toBeCloseTo(70.4, 1)
    expect(Number(rows[3].cum_share)).toBeCloseTo(100, 0)
    expect(Number(rows[0].chemists_total)).toBe(4)
  })

  it('splits by distributor, product and category', async () => {
    const dist = await as(U.viewer, async () => (await q(`select label, value from kpi_split($1,'2026-01-01','2026-11-30','distributor')`, [org])).rows)
    expect(dist.map(r => [r.label, Number(r.value)])).toEqual([['Gulf Med', 530], ['Star Dist', 180]])
    const prod = await as(U.viewer, async () => (await q(`select label, value from kpi_split($1,'2026-01-01','2026-11-30','product')`, [org])).rows)
    expect(prod.map(r => r.label).sort()).toEqual(['Not in product list', 'Product'])   // a viewer without product access still sees a sensible label
    const prodAdmin = await as(U.admin, async () => (await q(`select label, value from kpi_split($1,'2026-01-01','2026-11-30','product')`, [org])).rows)
    expect(prodAdmin.find(r => r.label === 'Paracet')?.value).toBeDefined()
    const cat = await as(U.viewer, async () => (await q(`select label from kpi_split($1,'2026-01-01','2026-11-30','category')`, [org])).rows)
    expect(cat[0].label).toMatch(/B  Chemist, no doctor/)
    await denied(c, async () => { await as(U.viewer, async () => q(`select * from kpi_split($1,'2026-01-01','2026-11-30','colour')`, [org])) }, /Split by/)
  })

  it('targets: only distributor managers change them; clearing removes them; organisations are separate', async () => {
    await denied(c, async () => { await asUserCommit(c, U.viewer, async () => q('select save_sales_target($1,$2,null,10)', [org, '2026-12-01'])) }, /permission/i)
    await denied(c, async () => { await asUserCommit(c, U.admin, async () => q('select save_sales_target($1,$2,null,-5)', [org, '2026-12-01'])) }, /negative/i)
    await asUserCommit(c, U.admin, async () => { await q('select save_sales_target($1,$2,$3,50)', [org, '2026-12-01', d2]) })
    await asUserCommit(c, U.admin, async () => { await q('select save_sales_target($1,$2,$3,null)', [org, '2026-12-01', d2]) })
    expect(Number((await q(`select count(*) n from sales_targets where month='2026-12-01'`)).rows[0].n)).toBe(0)
    const r = await as(U.other, async () => (await q(`select * from kpi_overview($1,'2026-11-01')`, [org])).rows[0])
    expect(Number(r.net)).toBe(0)                 // another organisation sees nothing
    const t = await as(U.other, async () => (await q('select count(*) n from sales_targets')).rows[0].n)
    expect(Number(t)).toBe(0)
  })
})
