import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'

let c: Client
const U: Record<string, string> = {}
let org = '', org2 = ''
let chFree = '', chFree2 = '', chUsed = '', docFree = '', docUsed = '', distFree = '', distUsed = ''
const q = (sql: string, p: unknown[] = []) => c.query(sql, p)

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'admin', 'viewer', 'other']) U[n] = await newUser(c, `${n}@cl.dev`)
  await q('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await q(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id
    org2 = (await q(`select platform_create_organization('Other','other','IN','INR') id`)).rows[0].id
    await q(`select platform_add_member($1,$2,'Org Admin')`, [org, U.admin])
    await q(`select platform_add_member($1,$2,'Viewer')`, [org, U.viewer])
    await q(`select platform_add_member($1,$2,'Org Admin')`, [org2, U.other])
  })
  await asUserCommit(c, U.admin, async () => { await q('select activate_my_memberships()') })
  await asUserCommit(c, U.viewer, async () => { await q('select activate_my_memberships()') })
  await asUserCommit(c, U.other, async () => { await q('select activate_my_memberships()') })

  distFree = (await q(`insert into distributors (org_id,name,country) values ($1,'Unused Dist','IN') returning id`, [org])).rows[0].id
  distUsed = (await q(`insert into distributors (org_id,name,country) values ($1,'Used Dist','IN') returning id`, [org])).rows[0].id
  const file = (await q(`insert into statement_files (org_id,distributor_id,filename,storage_path,sha256,period_start,period_end) values ($1,$2,'a.csv','p','clsha','2026-10-01','2026-10-31') returning id`, [org, distUsed])).rows[0].id
  chFree = (await q(`insert into pharmacies (org_id,code,registered_name,country) values ($1,'C1','Free One','IN') returning id`, [org])).rows[0].id
  chFree2 = (await q(`insert into pharmacies (org_id,code,registered_name,country) values ($1,'C2','Free Two','IN') returning id`, [org])).rows[0].id
  chUsed = (await q(`insert into pharmacies (org_id,code,registered_name,country) values ($1,'C3','Used One','IN') returning id`, [org])).rows[0].id
  docFree = (await q(`insert into doctors (org_id,code,name,country) values ($1,'D1','Dr Free','IN') returning id`, [org])).rows[0].id
  docUsed = (await q(`insert into doctors (org_id,code,name,country) values ($1,'D2','Dr Used','IN') returning id`, [org])).rows[0].id
  await q(`insert into pharmacy_aliases (org_id,pharmacy_id,alias,normalized) values ($1,$2,'Free 1','free 1')`, [org, chFree])
  await q(`insert into pharmacy_distributors (org_id,pharmacy_id,distributor_id) values ($1,$2,$3)`, [org, chFree, distFree])
  await q(`insert into doctor_pharmacy_map (org_id,doctor_id,pharmacy_id) values ($1,$2,$3)`, [org, docFree, chFree])
  await q(`insert into statement_lines (org_id,file_id,distributor_id,line_no,doc_type,invoice_ref,txn_date,pharmacy_name_raw,value,currency,pharmacy_id,match_status,dedupe_key)
           values ($1,$2,$3,1,'invoice','I1','2026-10-02','Used One',100,'INR',$4,'matched','k1')`, [org, file, distUsed, chUsed])
  await q(`insert into commitments (org_id,doctor_id,percentage,start_date) values ($1,$2,5,'2026-07-01')`, [org, docUsed])
})
afterAll(async () => { await c.end() })

const usage = (kind: string, ids: string[], who = U.admin) => asUser(c, who, async () => (await q('select * from cleanup_usage($1,$2,$3)', [org, kind, ids])).rows)
const del = (kind: string, ids: string[], who = U.admin, o = org) => asUserCommit(c, who, async () => (await q('select * from cleanup_delete($1,$2,$3)', [o, kind, ids])).rows[0])

describe('data clean-up: what is in use', () => {
  it('reports blocking and removable usage for chemists, doctors and distributors', async () => {
    const ch = await usage('chemist', [chFree, chUsed])
    expect(ch.filter(r => r.id === chUsed && r.blocks).map(r => r.source)).toEqual(['sale lines'])
    expect(ch.filter(r => r.id === chFree).every(r => !r.blocks)).toBe(true)
    expect(ch.filter(r => r.id === chFree).map(r => r.source).sort()).toEqual(['aliases', 'distributor links', 'doctor links'])
    expect((await usage('doctor', [docUsed])).some(r => r.blocks && r.source === 'commitments')).toBe(true)
    expect((await usage('distributor', [distUsed])).some(r => r.blocks && r.source === 'statements')).toBe(true)
    expect((await usage('distributor', [distFree])).some(r => r.blocks)).toBe(false)
  })
  it('needs the manage permission, and another organisation cannot be touched', async () => {
    await asUser(c, U.viewer, () => denied(c, () => q('select * from cleanup_usage($1,$2,$3)', [org, 'chemist', [chFree]]), /permission denied/))
    await asUser(c, U.other, () => denied(c, () => q('select * from cleanup_usage($1,$2,$3)', [org, 'chemist', [chFree]]), /permission denied/))
    await asUser(c, U.viewer, () => denied(c, () => q('select * from cleanup_delete($1,$2,$3)', [org, 'chemist', [chFree]]), /permission denied/))
  })
})

describe('data clean-up: delete', () => {
  it('deletes unused records with their aliases and links, and skips used ones', async () => {
    const r = await del('chemist', [chFree, chFree2, chUsed])
    expect(r).toMatchObject({ deleted: 2, skipped: 1 })
    expect((await q('select count(*)::int n from pharmacies where id = any($1)', [[chFree, chFree2]])).rows[0].n).toBe(0)
    expect((await q('select count(*)::int n from pharmacies where id = $1', [chUsed])).rows[0].n).toBe(1)
    expect((await q('select count(*)::int n from pharmacy_aliases where pharmacy_id = $1', [chFree])).rows[0].n).toBe(0)
    expect((await q('select count(*)::int n from doctor_pharmacy_map where pharmacy_id = $1', [chFree])).rows[0].n).toBe(0)
    expect((await q('select count(*)::int n from statement_lines where pharmacy_id = $1', [chUsed])).rows[0].n).toBe(1)
  })
  it('doctors and distributors: unused go, used stay', async () => {
    expect(await del('doctor', [docFree, docUsed])).toMatchObject({ deleted: 1, skipped: 1 })
    expect(await del('distributor', [distFree, distUsed])).toMatchObject({ deleted: 1, skipped: 1 })
    expect((await q('select name from doctors where org_id=$1 order by name', [org])).rows.map(r => r.name)).toEqual(['Dr Used'])
    expect((await q('select name from distributors where org_id=$1 order by name', [org])).rows.map(r => r.name)).toEqual(['Used Dist'])
  })
  it('refuses more than 500 at once, and never deletes records of another organisation', async () => {
    const many = Array.from({ length: 501 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
    await asUserCommit(c, U.admin, () => denied(c, () => q('select * from cleanup_delete($1,$2,$3)', [org, 'chemist', many]), /at most 500/))
    const other = (await q(`insert into pharmacies (org_id,code,registered_name,country) values ($1,'X1','Elsewhere','IN') returning id`, [org2])).rows[0].id
    expect(await del('chemist', [other])).toMatchObject({ deleted: 0 })
    expect((await q('select count(*)::int n from pharmacies where id=$1', [other])).rows[0].n).toBe(1)
  })
})
