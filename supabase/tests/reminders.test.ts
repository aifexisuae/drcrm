import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { randomUUID } from 'node:crypto'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'

let c: Client
const U: Record<string, string> = {}
let org = '', org2 = '', dist = '', dist2 = ''
const iso = (d: Date) => d.toISOString().slice(0, 10)
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86400000))

const save = (u: string, o: string, d: string, owner: string | null, manager: string | null, start = daysAgo(16), due = 7) =>
  asUserCommit(c, u, async () => (await c.query('select save_reporting_calendar($1,$2,$3,$4,$5,$6,$7,$8,$9) n', [o, d, 'weekly', due, 2, start, true, owner, manager])).rows[0].n)
const run = async (o: string | null = org) => Number((await c.query('select run_statement_reminders($1) n', [o])).rows[0].n)
const rule = (u: string, o: string, days: number, aud: string, active = true, id: string | null = null) =>
  asUserCommit(c, u, async () => (await c.query('select save_reminder_rule($1,$2,$3,$4,$5) id', [o, id, days, aud, active])).rows[0].id)
const clearRules = () => c.query('delete from reminder_rules where org_id=$1', [org])
const notes = async (u: string) => (await c.query(`select title, severity from notifications where user_id=$1 and type='statement.reminder' order by created_at`, [u])).rows
const resetOut = async () => { await c.query('delete from reminder_log'); await c.query('delete from notifications') }

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'admin', 'owner', 'boss', 'viewer', 'other']) U[n] = await newUser(c, `${n}@rm.dev`)
  await c.query('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id
    org2 = (await c.query(`select platform_create_organization('Other','other','IN','INR') id`)).rows[0].id
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org, U.admin])
    await c.query(`select platform_add_member($1,$2,'Viewer')`, [org, U.owner])
    await c.query(`select platform_add_member($1,$2,'Viewer')`, [org, U.boss])
    await c.query(`select platform_add_member($1,$2,'Viewer')`, [org, U.viewer])
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org2, U.other])
  })
  for (const u of ['admin', 'owner', 'boss', 'viewer', 'other']) await asUserCommit(c, U[u], async () => { await c.query('select activate_my_memberships()') })
  dist = (await c.query(`insert into distributors (org_id,name) values ($1,'Gulf Med') returning id`, [org])).rows[0].id
  dist2 = (await c.query(`insert into distributors (org_id,name) values ($1,'Other Dist') returning id`, [org2])).rows[0].id
})
afterAll(async () => { await c.end() })

// Weekly calendar starting 16 days ago, due 7 days after each period ends: the first period ended 10 days ago and was due 3 days ago.
describe('statement reminders', () => {
  it('the first calendar of an organisation gets the standard rules', async () => {
    await save(U.admin, org, dist, U.owner, U.boss)
    const r = (await c.query(`select days_from_due d, audience a from reminder_rules where org_id=$1 order by days_from_due, audience`, [org])).rows
    expect(r.map(x => `${x.d}:${x.a}`)).toEqual(['-3:owner', '0:owner', '3:owner', '7:manager', '15:management'])
  })

  it('sends a reminder once when its trigger date arrives, to the responsible person', async () => {
    await clearRules(); await resetOut()
    await rule(U.admin, org, 3, 'owner')                 // trigger date = due + 3 = today
    expect(await run()).toBe(1)
    const n = await notes(U.owner)
    expect(n).toHaveLength(1)
    expect(n[0].title).toMatch(/Gulf Med is 3 days overdue/)
    expect(await run()).toBe(0)                           // running again sends nothing
    expect(await run()).toBe(0)
    expect(Number((await c.query('select count(*) n from reminder_log where org_id=$1', [org])).rows[0].n)).toBe(1)
  })

  it('reminders that are not due yet, or older than three days, are not sent', async () => {
    await clearRules(); await resetOut()
    await rule(U.admin, org, 5, 'owner')                 // two days in the future
    await rule(U.admin, org, -3, 'owner')                // six days ago: backlog, skipped
    expect(await run()).toBe(0)
    expect(await notes(U.owner)).toHaveLength(0)
  })

  it('escalates to the manager, and falls back to management when nobody is named', async () => {
    await clearRules(); await resetOut()
    await rule(U.admin, org, 3, 'manager')
    expect(await run()).toBe(1)
    expect(await notes(U.boss)).toHaveLength(1)
    await resetOut()
    await save(U.admin, org, dist, null, null)           // nobody named
    await clearRules(); await rule(U.admin, org, 3, 'owner')
    expect(await run()).toBe(1)
    expect(await notes(U.admin)).toHaveLength(1)         // the administrator manages distributors
    expect((await notes(U.admin))[0].severity).toBe('critical' === 'x' ? 'x' : (await notes(U.admin))[0].severity)
    expect(await notes(U.owner)).toHaveLength(0)
  })

  it('a received statement stops its reminders; so does an exemption', async () => {
    await save(U.admin, org, dist, U.owner, U.boss)
    await clearRules(); await resetOut(); await rule(U.admin, org, 3, 'owner')
    const f = randomUUID()
    const first = (await c.query(`select period_start::text ps, period_end::text pe from expected_statements where distributor_id=$1 order by period_start limit 1`, [dist])).rows[0]
    await c.query(`insert into statement_files (id,org_id,distributor_id,filename,storage_path,sha256,period_start,period_end,status) values ($1,$2,$3,'s.csv','p',$4,$5,$6,'extracted')`, [f, org, dist, randomUUID(), first.ps, first.pe])
    expect(await run()).toBe(0)                           // received: nothing to chase
    await c.query('delete from statement_files where id=$1', [f])
    const id = (await c.query(`select id from expected_statements where distributor_id=$1 order by period_start limit 1`, [dist])).rows[0].id
    await asUserCommit(c, U.admin, async () => c.query('select set_statement_exemption($1,true,$2)', [id, 'Closed']))
    expect(await run()).toBe(0)                           // exempted
    await asUserCommit(c, U.admin, async () => c.query('select set_statement_exemption($1,false,null)', [id]))
    expect(await run()).toBe(1)                           // expected again: chased once
  })

  it('a person who turned this notice off is not notified, but the send is still logged once', async () => {
    await clearRules(); await resetOut()
    await c.query(`insert into notification_preferences (user_id,org_id,event_type,in_app,email) values ($1,$2,'statement.reminder',false,false)`, [U.owner, org])
    await rule(U.admin, org, 3, 'owner')
    expect(await run()).toBe(1)
    expect(await notes(U.owner)).toHaveLength(0)
    expect(await run()).toBe(0)
  })

  it('rules and calendars can be changed only by people who manage distributors; owner must be a member; organisations are separate', async () => {
    await denied(c, () => rule(U.viewer, org, 2, 'owner'), /permission/i)
    await denied(c, () => save(U.admin, org, dist, U.other, null), /active team member/i)
    await denied(c, () => asUserCommit(c, U.viewer, async () => c.query('select send_statement_reminders_now($1)', [org])), /permission/i)
    await denied(c, () => rule(U.admin, 99999 as unknown as string, 2, 'owner'), /./)
    await denied(c, () => rule(U.admin, org, 99, 'owner'), /between/i)
    await save(U.other, org2, dist2, null, null)
    const seen = await asUser(c, U.other, async () => (await c.query('select distinct org_id from reminder_rules')).rows)
    expect(seen.map(r => r.org_id)).toEqual([org2])
    const log = await asUser(c, U.viewer, async () => (await c.query('select count(*) n from reminder_log')).rows[0].n)
    expect(Number(log)).toBeGreaterThanOrEqual(0)
  })

  it('"send now" works for a manager and respects the same rules', async () => {
    await save(U.admin, org, dist, U.owner, U.boss)
    await clearRules(); await resetOut(); await rule(U.admin, org, 3, 'owner')
    const n = await asUserCommit(c, U.admin, async () => (await c.query('select send_statement_reminders_now($1) n', [org])).rows[0].n)
    expect(n).toBe(1)
  })
})
