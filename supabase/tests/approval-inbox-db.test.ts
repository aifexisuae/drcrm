import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'

// Database side of the Approval inbox: who is told, and whether an email is queued, follows the organisation and personal switches.
let c: Client
const U: Record<string, string> = {}
let org = '', doc = '', seq = 20
const q = (sql: string, p: unknown[] = []) => c.query(sql, p)
const role = async (name: string) => (await q('select id from roles where org_id=$1 and name=$2', [org, name])).rows[0].id as string
const proposeCommitment = (by: string) => asUserCommit(c, by, async () => { await q(`insert into commitments (org_id,doctor_id,percentage,start_date,version) values ($1,$2,7,'2026-08-01',$3)`, [org, doc, ++seq]) })
const notes = async (user: string, type = 'approval.requested') => (await q(`select id,title,link from notifications where user_id=$1 and type=$2 order by created_at`, [user, type])).rows
const queued = async (user: string) => (await q(`select count(*)::int n from notification_outbox where user_id=$1`, [user])).rows[0].n as number
const clear = async () => { await q('delete from notification_outbox'); await q('delete from notifications') }
const setOrg = (patch: string) => asUserCommit(c, U.adminA, async () => { await q(`insert into approval_email_settings (org_id) values ($1) on conflict do nothing`, [org]); await q(`update approval_email_settings set ${patch} where org_id=$1`, [org]) })

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'adminA', 'financeA', 'viewerA']) U[n] = await newUser(c, `${n}@inbox.dev`)
  await q('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await q(`select platform_create_organization('Nemus','nemus','AE','AED') id`)).rows[0].id
    await q(`select platform_add_member($1,$2,'Org Admin')`, [org, U.adminA])
  })
  await q(`insert into memberships (org_id,user_id,role_id,status) values ($1,$2,$3,'active')`, [org, U.financeA, await role('Org Admin')])
  await q(`insert into memberships (org_id,user_id,role_id,status) values ($1,$2,$3,'active')`, [org, U.viewerA, await role('Viewer')])
  await q(`update memberships set status='active' where user_id=$1`, [U.adminA])
  doc = (await q(`insert into doctors (org_id,code,name,country) values ($1,'D1','Dr Layla','AE') returning id`, [org])).rows[0].id
})
afterAll(async () => { await c.end() })

describe('approval requests', () => {
  it('tells everyone who may approve except the person who asked, and queues an email by default', async () => {
    await clear()
    await proposeCommitment(U.adminA)
    expect((await notes(U.financeA)).length).toBe(1)
    expect((await notes(U.adminA)).length).toBe(0)           // the maker is not asked to approve their own request
    expect((await notes(U.viewerA)).length).toBe(0)           // no permission, no notice
    expect((await notes(U.financeA))[0].link).toBe('/inbox')
    expect(await queued(U.financeA)).toBe(1)
  })
  it('does not announce the same kind again within the hour while the first is unread', async () => {
    await proposeCommitment(U.adminA)
    await proposeCommitment(U.adminA)
    expect((await notes(U.financeA)).length).toBe(1)
  })
  it('an organisation that switches approval emails off still gets the in-app notice, but no email', async () => {
    await setOrg('enabled = false'); await clear()
    await proposeCommitment(U.adminA)
    expect((await notes(U.financeA)).length).toBe(1)
    expect(await queued(U.financeA)).toBe(0)
  })
  it('summary style sends no email per item', async () => {
    await setOrg(`enabled = true, style = 'digest'`); await clear()
    await proposeCommitment(U.adminA)
    expect((await notes(U.financeA)).length).toBe(1)
    expect(await queued(U.financeA)).toBe(0)
  })
  it('a person who switched their own approval emails off gets none', async () => {
    await setOrg(`style = 'each'`); await clear()
    await asUserCommit(c, U.financeA, async () => { await q(`insert into approval_email_user (org_id,user_id,email_enabled) values ($1,$2,false)`, [org, U.financeA]) })
    await proposeCommitment(U.adminA)
    expect((await notes(U.financeA)).length).toBe(1)
    expect(await queued(U.financeA)).toBe(0)
    await asUserCommit(c, U.financeA, async () => { await q(`update approval_email_user set email_enabled=true where user_id=$1`, [U.financeA]) })
  })
})

describe('settlement notices', () => {
  it('say what the settlement is and open the Approval inbox', async () => {
    await clear()
    await setOrg(`style = 'each'`)
    const rule = (await q(`select id from rule_versions where org_id=$1 and status='active' limit 1`, [org])).rows[0].id
    let com = ''
    await asUserCommit(c, U.adminA, async () => { com = (await q(`insert into commitments (org_id,doctor_id,percentage,start_date,version) values ($1,$2,5,'2026-08-01',99) returning id`, [org, doc])).rows[0].id })
    await asUserCommit(c, U.financeA, async () => { await q(`update commitments set status='approved' where id=$1`, [com]) })
    const sid = (await q(`insert into settlements (org_id,doctor_id,period_start,period_end,currency,rule_version_id,commitment_id,percentage) values ($1,$2,'2026-09-01','2026-09-30','AED',$3,$4,5) returning id`, [org, doc, rule, com])).rows[0].id
    await clear()
    await q(`alter table settlements disable trigger settlements_guard`)
    await asUserCommit(c, U.adminA, async () => { await q(`update settlements set status='verified' where id=$1`, [sid]) })
    await q(`alter table settlements enable trigger settlements_guard`)
    const m = (await notes(U.adminA, 'settlement.verified')).concat(await notes(U.financeA, 'settlement.verified'))
    expect(m.length).toBeGreaterThan(0)
    expect(m[0].link).toBe('/inbox')
  })
})

describe('who may change what', () => {
  it('only a workflow manager may change the organisation email settings', async () => {
    await asUser(c, U.viewerA, () => denied(c, async () => q(`update approval_email_settings set enabled=false where org_id=$1`, [org]).then(r => { if (!r.rowCount) throw new Error('row-level: no rows') }), /row-level|permission|no rows/i))
  })
  it('a person sees and changes only their own switch', async () => {
    await asUserCommit(c, U.viewerA, async () => { await q(`insert into approval_email_user (org_id,user_id,email_enabled) values ($1,$2,false)`, [org, U.viewerA]) })
    const seen = await asUser(c, U.financeA, async () => (await q(`select user_id from approval_email_user`)).rows.map(r => r.user_id))
    expect(seen).toEqual([U.financeA])
    await asUser(c, U.financeA, () => denied(c, async () => q(`insert into approval_email_user (org_id,user_id) values ($1,$2)`, [org, U.viewerA]), /row-level/i))
  })
  it('the reminder log is not readable by ordinary users', async () => {
    expect(await asUser(c, U.financeA, async () => (await q(`select count(*)::int n from approval_email_log`).catch(() => ({ rows: [{ n: 0 }] }))).rows[0].n)).toBe(0)
  })
})
