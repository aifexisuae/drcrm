import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'

// The doctor / pharmacy / commitment / advance screens rely on these database guarantees.
let c: Client
const U: Record<string, string> = {}
let org = '', doc = '', pharm = ''
const role = async (name: string) => (await c.query('select id from roles where org_id=$1 and name=$2', [org, name])).rows[0].id as string

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'admin', 'compliance', 'finance', 'viewer']) U[n] = await newUser(c, `${n}@md.dev`)
  await c.query('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org, U.admin])
  })
  await asUserCommit(c, U.admin, async () => {
    await c.query('select activate_my_memberships()')
    for (const [u, r] of [['compliance', 'Compliance Officer'], ['finance', 'Finance Manager'], ['viewer', 'Viewer']])
      await c.query(`insert into memberships (org_id,user_id,role_id,status) values ($1,$2,$3,'active')`, [org, U[u], await role(r)])
  })
  doc = (await c.query(`insert into doctors (org_id, code, name, country) values ($1,'DR-0001','Dr One','IN') returning id`, [org])).rows[0].id
  pharm = (await c.query(`insert into pharmacies (org_id, code, registered_name, country) values ($1,'PH-0001','Acme Pharmacy','IN') returning id`, [org])).rows[0].id
})
afterAll(async () => { await c.end() })

describe('doctor–pharmacy mapping', () => {
  it('the proposer cannot approve their own mapping, a second person can', async () => {
    const id = await asUserCommit(c, U.admin, async () =>
      (await c.query(`insert into doctor_pharmacy_map (org_id,doctor_id,pharmacy_id) values ($1,$2,$3) returning id`, [org, doc, pharm])).rows[0].id)
    await asUser(c, U.admin, () => denied(c, () => c.query(`update doctor_pharmacy_map set status='approved' where id=$1`, [id])))
    await asUser(c, U.compliance, async () => {
      await c.query(`update doctor_pharmacy_map set status='approved' where id=$1`, [id])
      const r = (await c.query('select status, approved_by from doctor_pharmacy_map where id=$1', [id])).rows[0]
      expect(r.status).toBe('approved'); expect(r.approved_by).toBe(U.compliance)
    })
  })
})

describe('commitments', () => {
  it('needs a second approver, versions are unique, approved rows are frozen', async () => {
    const id = await asUserCommit(c, U.admin, async () =>
      (await c.query(`insert into commitments (org_id,doctor_id,percentage,start_date,version) values ($1,$2,10,'2026-04-01',1) returning id`, [org, doc])).rows[0].id)
    await asUserCommit(c, U.admin, () => denied(c, () => c.query(`insert into commitments (org_id,doctor_id,percentage,start_date,version) values ($1,$2,12,'2026-04-01',1)`, [org, doc])))
    await asUser(c, U.admin, () => denied(c, () => c.query(`update commitments set status='approved' where id=$1`, [id])))
    await asUserCommit(c, U.compliance, async () => { await c.query(`update commitments set status='approved' where id=$1`, [id]) })
    await asUser(c, U.admin, () => denied(c, () => c.query(`update commitments set percentage=50 where id=$1`, [id]), /frozen/))
    // a later version supersedes: approved -> superseded and closing the period are still allowed
    await asUserCommit(c, U.admin, async () => { await c.query(`update commitments set status='superseded', end_date='2026-09-30' where id=$1`, [id]) })
  })
})

describe('advances', () => {
  it('needs a second approver and a unique payment reference', async () => {
    const ins = (ref: string) => c.query(`insert into advances (org_id,doctor_id,amount,currency,paid_on,mode,reference) values ($1,$2,20000,'INR','2026-05-01','Bank transfer',$3) returning id`, [org, doc, ref])
    const id = await asUserCommit(c, U.admin, async () => (await ins('UTR-1')).rows[0].id)
    await asUserCommit(c, U.admin, () => denied(c, () => ins('UTR-1'), /duplicate/))
    await asUser(c, U.admin, () => denied(c, () => c.query(`update advances set status='approved' where id=$1`, [id])))
    await asUser(c, U.finance, async () => {
      await c.query(`update advances set status='approved' where id=$1`, [id])
      expect((await c.query('select approved_by from advances where id=$1', [id])).rows[0].approved_by).toBe(U.finance)
    })
  })
})

describe('pharmacy aliases', () => {
  it('managers can remove a mistyped alias, read-only users cannot, and an alias is unique per organisation', async () => {
    const id = await asUserCommit(c, U.admin, async () =>
      (await c.query(`insert into pharmacy_aliases (org_id,pharmacy_id,alias,normalized) values ($1,$2,'Acme Pharma','acme pharma') returning id`, [org, pharm])).rows[0].id)
    await asUserCommit(c, U.admin, () => denied(c, () => c.query(`insert into pharmacy_aliases (org_id,pharmacy_id,alias,normalized) values ($1,$2,'ACME  pharma','acme pharma')`, [org, pharm]), /duplicate/))
    await asUser(c, U.viewer, () => denied(c, () => c.query('delete from pharmacy_aliases where id=$1', [id])))
    await asUser(c, U.admin, async () => { expect((await c.query('delete from pharmacy_aliases where id=$1', [id])).rowCount).toBe(1) })
  })
})
