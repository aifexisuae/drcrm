import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'

// Product master, dated prices and stock-and-sale lines: who may see and change them.
let c: Client
const U: Record<string, string> = {}
let org = '', org2 = '', product = ''
const role = async (name: string) => (await c.query('select id from roles where org_id=$1 and name=$2', [org, name])).rows[0].id as string

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'admin', 'finance', 'viewer', 'other']) U[n] = await newUser(c, `${n}@pr.dev`)
  await c.query('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id
    org2 = (await c.query(`select platform_create_organization('Other','other','IN','INR') id`)).rows[0].id
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org, U.admin])
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org2, U.other])
  })
  await asUserCommit(c, U.admin, async () => {
    await c.query('select activate_my_memberships()')
    for (const [u, r] of [['finance', 'Finance Manager'], ['viewer', 'Viewer']])
      await c.query(`insert into memberships (org_id,user_id,role_id,status) values ($1,$2,$3,'active')`, [org, U[u], await role(r)])
  })
  await asUserCommit(c, U.other, async () => { await c.query('select activate_my_memberships()') })
})
afterAll(async () => { await c.end() })

describe('product master', () => {
  it('Org Admin adds a product with a price; code is unique per organisation', async () => {
    await asUserCommit(c, U.admin, async () => {
      product = (await c.query(`insert into products (org_id, code, name, pack, aliases) values ($1,'PR-0001','Alocerene Bar','100g','{"Alocerene Bar-100 Gm"}') returning id`, [org])).rows[0].id
      await c.query(`insert into product_prices (org_id, product_id, valid_from, nrv, ptr) values ($1,$2,'2026-10-01',132.79,169.49)`, [org, product])
    })
    await asUserCommit(c, U.admin, () => denied(c, () => c.query(`insert into products (org_id, code, name) values ($1,'PR-0001','Dup')`, [org]), /duplicate/))
  })
  it('a price for the same product and date cannot be added twice; a new date can', async () => {
    await asUserCommit(c, U.admin, () => denied(c, () => c.query(`insert into product_prices (org_id, product_id, valid_from, nrv, ptr) values ($1,$2,'2026-10-01',1,1)`, [org, product]), /duplicate/))
    await asUserCommit(c, U.admin, async () => { await c.query(`insert into product_prices (org_id, product_id, valid_from, nrv, ptr) values ($1,$2,'2026-11-01',140,180)`, [org, product]) })
  })
  it('prices are never edited or deleted', async () => {
    await asUser(c, U.admin, () => denied(c, () => c.query(`update product_prices set ptr = 1 where product_id=$1`, [product])))
    await asUser(c, U.admin, () => denied(c, () => c.query(`delete from product_prices where product_id=$1`, [product])))
  })
  it('negative prices are refused', async () => {
    await asUserCommit(c, U.admin, () => denied(c, () => c.query(`insert into product_prices (org_id, product_id, valid_from, nrv, ptr) values ($1,$2,'2027-01-01',-1,1)`, [org, product]), /check/))
  })
  it('Finance can view but not change; a Viewer sees nothing', async () => {
    await asUser(c, U.finance, async () => { expect((await c.query('select id from products')).rowCount).toBe(1); expect((await c.query('select id from product_prices')).rowCount).toBe(2) })
    await asUser(c, U.finance, () => denied(c, () => c.query(`insert into products (org_id, code, name) values ($1,'PR-0002','X')`, [org])))
    await asUser(c, U.finance, () => denied(c, () => c.query(`update products set name='Hack' where id=$1`, [product])))
    await asUser(c, U.viewer, async () => { expect((await c.query('select id from products')).rowCount).toBe(0); expect((await c.query('select id from product_prices')).rowCount).toBe(0) })
    await asUser(c, U.viewer, () => denied(c, () => c.query(`insert into products (org_id, code, name) values ($1,'PR-0003','X')`, [org])))
  })
  it('another organisation cannot see or write these products', async () => {
    await asUser(c, U.other, async () => { expect((await c.query('select id from products')).rowCount).toBe(0) })
    await asUser(c, U.other, () => denied(c, () => c.query(`insert into products (org_id, code, name) values ($1,'PR-0009','X')`, [org])))
    await asUser(c, U.other, () => denied(c, () => c.query(`update products set active=false where id=$1`, [product])))
  })
  it('changes are written to the audit log', async () => {
    const r = await c.query(`select count(*)::int n from audit_log where org_id=$1 and entity in ('products','product_prices')`, [org])
    expect(r.rows[0].n).toBeGreaterThanOrEqual(3)
  })
})

describe('stock and sale lines', () => {
  it('a line keeps product, free quantity and both values; the org-fixed trigger still applies', async () => {
    const dist = (await c.query(`insert into distributors (org_id, name, country) values ($1,'Gulf Med','IN') returning id`, [org])).rows[0].id
    const file = (await c.query(`insert into statement_files (org_id, distributor_id, filename, storage_path, sha256, period_start, period_end, kind, value_basis) values ($1,$2,'ss.csv','p','abc','2026-10-01','2026-10-31','stock_sale','ptr') returning id`, [org, dist])).rows[0].id
    await asUserCommit(c, U.admin, async () => {
      await c.query(`insert into statement_lines (org_id, file_id, distributor_id, line_no, doc_type, invoice_ref, line_ref, txn_date, pharmacy_name_raw, sku, quantity, value, currency, dedupe_key, product_id, free_quantity, ptr_value, nrv_value)
        values ($1,$2,$3,2,'invoice','SS-2026-10','PR-0001','2026-10-31','Trust Chemist','PR-0001',90,15254.10,'INR','k1',$4,18,15254.10,11951.10)`, [org, file, dist, product])
    })
    const r = (await c.query('select free_quantity, ptr_value, nrv_value from statement_lines where dedupe_key=$1', ['k1'])).rows[0]
    expect(Number(r.free_quantity)).toBe(18); expect(Number(r.ptr_value)).toBe(15254.1); expect(Number(r.nrv_value)).toBe(11951.1)
  })
  it('a line cannot point at another organisation’s product', async () => {
    const p2 = (await c.query(`insert into products (org_id, code, name) values ($1,'PR-0001','Theirs') returning id`, [org2])).rows[0].id
    const dist = (await c.query(`select id from distributors where org_id=$1`, [org])).rows[0].id
    const file = (await c.query(`select id from statement_files where org_id=$1`, [org])).rows[0].id
    await expect(c.query(`insert into statement_lines (org_id, file_id, distributor_id, line_no, doc_type, invoice_ref, txn_date, pharmacy_name_raw, value, currency, dedupe_key, product_id)
      values ($1,$2,$3,3,'invoice','SS','2026-10-31','X',1,'INR','k2',$4)`, [org, file, dist, p2])).rejects.toThrow(/foreign key|violates/)
  })
  it('the statement type and value basis only accept known values', async () => {
    const dist = (await c.query(`select id from distributors where org_id=$1`, [org])).rows[0].id
    await expect(c.query(`insert into statement_files (org_id, distributor_id, filename, storage_path, sha256, period_start, period_end, kind) values ($1,$2,'x','p','zzz','2026-10-01','2026-10-31','bogus')`, [org, dist])).rejects.toThrow(/check/)
  })
  it('value basis accepts ptr, nrv and statement only', async () => {
    const dist = (await c.query(`select id from distributors where org_id=$1`, [org])).rows[0].id
    await c.query(`insert into statement_files (org_id, distributor_id, filename, storage_path, sha256, period_start, period_end, kind, value_basis) values ($1,$2,'s.pdf','p','st1','2026-09-01','2026-09-30','stock_sale','statement')`, [org, dist])
    await expect(c.query(`insert into statement_files (org_id, distributor_id, filename, storage_path, sha256, period_start, period_end, kind, value_basis) values ($1,$2,'y','p','st2','2026-09-01','2026-09-30','stock_sale','other')`, [org, dist])).rejects.toThrow(/check/)
  })
})

describe('doctor scheme', () => {
  it('is optional text up to 40 characters', async () => {
    await c.query(`insert into doctors (org_id, code, name, country, scheme) values ($1,'DR-1','A','IN','10+2')`, [org])
    await expect(c.query(`insert into doctors (org_id, code, name, country, scheme) values ($1,'DR-2','B','IN',$2)`, [org, 'x'.repeat(41)])).rejects.toThrow(/check/)
  })
})
