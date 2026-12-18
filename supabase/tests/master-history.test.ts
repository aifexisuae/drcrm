import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'
import { historyRows, userIdsIn, type HistoryEntry } from '@/lib/master-history'

describe('history rows (plain text)', () => {
  const e = (id: number, action: string, details: unknown, extra: Partial<HistoryEntry> = {}): HistoryEntry =>
    ({ id, created_at: '2026-12-18T10:00:00Z', actor_kind: 'tenant', actor_name: 'Asha', action, entity: 'doctors', details, ...extra })
  it('shows one row per changed field with old and new, and hides bookkeeping fields', () => {
    const rows = historyRows([e(5, 'update', { changed: { territory: { old: 'RtNagar', new: 'RtNagar-T1' }, active: { old: true, new: false }, version: { old: 1, new: 2 }, updated_at: { old: 'a', new: 'b' } } })])
    expect(rows.map(r => [r.field, r.from, r.to, r.version, r.who])).toEqual([
      ['Territory', 'RtNagar', 'RtNagar-T1', 'v2', 'Asha'], ['Status', 'Active', 'Inactive', 'v2', 'Asha']])
    expect(rows.map(r => r.first)).toEqual([true, false])
  })
  it('names people instead of ids', () => {
    const d = { changed: { mr_user_id: { old: null, new: 'u1' } } }
    expect(userIdsIn([e(1, 'update', d)])).toEqual(['u1'])
    expect(historyRows([e(1, 'update', d)], i => (i === 'u1' ? 'Gayatri' : null))[0]).toMatchObject({ field: 'MR', from: '—', to: 'Gayatri' })
  })
  it('shows creation, deletion, system actors and product prices', () => {
    expect(historyRows([e(1, 'insert', { row: { code: 'D1', name: 'Dr A' } })])[0]).toMatchObject({ field: 'Record created', to: 'Dr A', version: 'v1' })
    expect(historyRows([e(2, 'delete', {})])[0].field).toBe('Record deleted')
    expect(historyRows([e(3, 'update', { changed: { name: { old: 'a', new: 'b' } } }, { actor_kind: 'system', actor_name: null })])[0].who).toBe('System')
    const p = historyRows([e(4, 'insert', { row: { product_id: 'p', nrv: 10, ptr: 12, valid_from: '2026-12-01' } }, { entity: 'product_prices' })])
    expect(p[0]).toMatchObject({ field: 'New price', to: 'NRV 10 · PTR 12 from 2026-12-01' })
  })
})

let c: Client
const U: Record<string, string> = {}
let org = '', org2 = '', doc = '', prod = ''
beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'admin', 'viewer', 'other']) U[n] = await newUser(c, `${n}@mh.dev`)
  await c.query('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id
    org2 = (await c.query(`select platform_create_organization('Other','other','IN','INR') id`)).rows[0].id
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org, U.admin])
    await c.query(`select platform_add_member($1,$2,'Viewer')`, [org, U.viewer])
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org2, U.other])
  })
  for (const n of ['admin', 'viewer', 'other']) await asUserCommit(c, U[n], async () => { await c.query('select activate_my_memberships()') })
  doc = (await c.query(`insert into doctors (org_id,code,name,country) values ($1,'D1','Dr A','IN') returning id`, [org])).rows[0].id
  prod = (await c.query(`insert into products (org_id,code,name) values ($1,'P1','Prod') returning id`, [org])).rows[0].id
  await asUserCommit(c, U.admin, async () => {
    await c.query(`update doctors set territory='North' where id=$1`, [doc])
    await c.query(`update doctors set territory='South', active=false where id=$1`, [doc])
    await c.query(`insert into product_prices (org_id,product_id,valid_from,nrv,ptr) values ($1,$2,'2026-12-01',10,12)`, [org, prod])
  })
})
afterAll(async () => { await c.end() })

describe('master_history (database)', () => {
  it('returns the record’s changes, newest first, with the person who made them', async () => {
    const r = await asUser(c, U.viewer, async () => (await c.query(`select * from master_history($1,'doctors',$2)`, [org, doc])).rows)
    expect(r.length).toBeGreaterThanOrEqual(2)
    expect(r[0].id > r[1].id).toBe(true)
    expect(r[0].details.changed.territory).toEqual({ old: 'North', new: 'South' })
    expect(r[0].details.changed.version.new).toBe(3)
    expect(r[0].actor_name).toBeTruthy()
  })
  it('a product’s history includes its price additions', async () => {
    const r = await asUser(c, U.admin, async () => (await c.query(`select entity from master_history($1,'products',$2)`, [org, prod])).rows)
    expect(r.map(x => x.entity)).toContain('product_prices')
  })
  it('refuses other organisations, anonymous callers and unsupported record types', async () => {
    await asUser(c, U.other, async () => { await denied(c, () => c.query(`select * from master_history($1,'doctors',$2)`, [org, doc]), /forbidden/) })
    await asUser(c, null, async () => { await denied(c, () => c.query(`select * from master_history($1,'doctors',$2)`, [org, doc]), /permission denied/) })
    await asUser(c, U.admin, async () => { await denied(c, () => c.query(`select * from master_history($1,'settlements',$2)`, [org, doc]), /unsupported/) })
  })
  it('is read-only and additive, and every master screen shows the card', () => {
    const m = readFileSync('supabase/migrations/20260101000062_master_history.sql', 'utf8')
    expect(m).not.toMatch(/drop |delete from|insert into|update public/i)
    for (const [p, ent] of [['doctors', 'doctors'], ['distributors', 'distributors'], ['pharmacies', 'pharmacies'], ['products', 'products']])
      expect(readFileSync(`app/o/[slug]/${p}/[id]/page.tsx`, 'utf8'), p).toContain(`entity="${ent}"`)
  })
})
