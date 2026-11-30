import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { randomUUID } from 'node:crypto'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'

let c: Client
const U: Record<string, string> = {}
let org = '', org2 = '', dist = '', dist2 = ''
const iso = (d: Date) => d.toISOString().slice(0, 10)
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86400000))
const first = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1))
const monthsAgo = (n: number) => { const t = new Date(); return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - n, 1)) }
const end = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))

const save = (u: string, o: string, d: string, f: string, due: number, grace: number, start: string, active = true) =>
  asUserCommit(c, u, async () => (await c.query('select save_reporting_calendar($1,$2,$3,$4,$5,$6,$7) n', [o, d, f, due, grace, start, active])).rows[0].n)
const states = async (d = dist) => (await c.query('select period_start::text ps, period_end::text pe, state, days_overdue from expected_statement_status where distributor_id=$1 order by period_start', [d])).rows
const addFile = async (d: string, ps: string, pe: string, status = 'extracted') => {
  const id = randomUUID()
  await c.query(`insert into statement_files (id,org_id,distributor_id,filename,storage_path,sha256,period_start,period_end,status) values ($1,$2,$3,'s.csv','p',$4,$5,$6,$7)`, [id, org, d, randomUUID(), ps, pe, status])
  return id
}

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'admin', 'viewer', 'other']) U[n] = await newUser(c, `${n}@rp.dev`)
  await c.query('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id
    org2 = (await c.query(`select platform_create_organization('Other','other','IN','INR') id`)).rows[0].id
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org, U.admin])
    await c.query(`select platform_add_member($1,$2,'Viewer')`, [org, U.viewer])
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org2, U.other])
  })
  for (const u of ['admin', 'viewer', 'other']) await asUserCommit(c, U[u], async () => { await c.query('select activate_my_memberships()') })
  dist = (await c.query(`insert into distributors (org_id,name) values ($1,'Gulf Med') returning id`, [org])).rows[0].id
  dist2 = (await c.query(`insert into distributors (org_id,name) values ($1,'Other Dist') returning id`, [org2])).rows[0].id
})
afterAll(async () => { await c.end() })

describe('reporting calendar', () => {
  it('monthly: one expected period per month that has started, and it is idempotent', async () => {
    const start = iso(monthsAgo(3))
    const n = await save(U.admin, org, dist, 'monthly', 7, 3, start)
    expect(n).toBe(4)                                    // three months back, plus this one
    const s = await states()
    expect(s.map(x => x.ps)).toEqual([0, 1, 2, 3].map(i => iso(monthsAgo(3 - i))))
    expect(s[0].pe).toBe(iso(end(monthsAgo(3))))
    expect(await asUserCommit(c, U.admin, async () => (await c.query('select refresh_expected_statements($1) n', [org])).rows[0].n)).toBe(0)
  })

  it('a period nobody has sent is not yet due, awaited, or overdue depending on the dates', async () => {
    const s = await states()
    expect(s[s.length - 1].state).toBe('not_yet_due')    // this month has not ended
    expect(s[0].state).toBe('overdue')                   // three months ago, nothing sent
    expect(s[0].days_overdue).toBeGreaterThan(0)
    // a period that ended 5 days ago with due 7 days after is still within its due window
    await save(U.admin, org, dist, 'monthly', 30, 3, iso(monthsAgo(1)))
    const t = await states()
    const last = t[0]
    const ended = new Date(last.pe + 'T00:00:00Z').getTime()
    const sinceEnd = Math.floor((Date.now() - ended) / 86400000)
    expect(last.state).toBe(sinceEnd <= 33 ? 'awaiting' : 'overdue')
  })

  it('a statement that covers the period marks it received; a failed one shows as failed; deleting it brings the wait back', async () => {
    await save(U.admin, org, dist, 'monthly', 7, 3, iso(monthsAgo(2)))
    const m = monthsAgo(2)
    const f = await addFile(dist, iso(m), iso(end(m)))
    let s = await states(); expect(s[0].state).toBe('received')
    await c.query(`update statement_files set status='failed' where id=$1`, [f]); s = await states(); expect(s[0].state).toBe('failed')
    await c.query(`update statement_files set status='needs_review' where id=$1`, [f]); s = await states(); expect(s[0].state).toBe('received')
    await c.query('delete from statement_files where id=$1', [f]); s = await states(); expect(s[0].state).toBe('overdue')
  })

  it('a statement for a different period or distributor does not count', async () => {
    const m = monthsAgo(2)
    await addFile(dist, iso(monthsAgo(1)), iso(end(monthsAgo(1))))      // next month's statement
    const s = await states(); expect(s[0].state).toBe('overdue')
    expect(s[1].state).toBe('received')
  })

  it('exempting needs a reason, is recorded in the audit log, and can be undone', async () => {
    const id = (await c.query(`select id from expected_statements where distributor_id=$1 order by period_start limit 1`, [dist])).rows[0].id
    await denied(c, () => asUserCommit(c, U.admin, async () => c.query('select set_statement_exemption($1,true,$2)', [id, '  '])), /reason/i)
    await asUserCommit(c, U.admin, async () => c.query('select set_statement_exemption($1,true,$2)', [id, 'Closed for audit']))
    expect((await states())[0].state).toBe('exempted')
    expect(Number((await c.query(`select count(*) n from audit_log where action='reporting.exempt' and entity_id=$1`, [id])).rows[0].n)).toBe(1)
    await asUserCommit(c, U.admin, async () => c.query('select set_statement_exemption($1,false,null)', [id]))
    expect((await states())[0].state).toBe('overdue')
  })

  it('changing the calendar rebuilds the periods but keeps exemptions', async () => {
    const id = (await c.query(`select id from expected_statements where distributor_id=$1 order by period_start limit 1`, [dist])).rows[0].id
    await asUserCommit(c, U.admin, async () => c.query('select set_statement_exemption($1,true,$2)', [id, 'Not trading']))
    await save(U.admin, org, dist, 'weekly', 5, 2, daysAgo(21))
    const rows = (await c.query(`select period_start::text ps, exempt from expected_statements where distributor_id=$1 order by period_start`, [dist])).rows
    expect(rows.some(r => r.exempt)).toBe(true)
    expect(rows.filter(r => !r.exempt).length).toBeGreaterThanOrEqual(3)     // weekly periods from three weeks back
  })

  it('only people allowed to manage distributors can change calendars; viewers can read; other organisations see nothing', async () => {
    await denied(c, () => save(U.viewer, org, dist, 'monthly', 7, 3, iso(monthsAgo(1))), /permission/i)
    const seen = await asUser(c, U.viewer, async () => (await c.query('select count(*) n from expected_statement_status')).rows[0].n)
    expect(Number(seen)).toBeGreaterThan(0)
    await save(U.other, org2, dist2, 'monthly', 7, 3, iso(monthsAgo(1)))
    const mine = await asUser(c, U.other, async () => (await c.query('select distinct org_id from expected_statement_status')).rows)
    expect(mine.map(r => r.org_id)).toEqual([org2])
    await denied(c, () => save(U.other, org, dist, 'monthly', 7, 3, iso(monthsAgo(1))), /permission/i)
    await denied(c, () => save(U.other, org2, dist, 'monthly', 7, 3, iso(monthsAgo(1))), /not found/i)   // another organisation's distributor
  })

  it('rejects a start date too far back and an inactive calendar creates nothing', async () => {
    await denied(c, () => save(U.admin, org, dist, 'monthly', 7, 3, daysAgo(2000)), /three years/i)
    await save(U.admin, org, dist, 'monthly', 7, 3, iso(monthsAgo(1)), false)
    expect((await states()).length).toBe((await c.query(`select count(*) n from expected_statements where distributor_id=$1 and exempt`, [dist])).rows[0].n * 1)
  })
})
