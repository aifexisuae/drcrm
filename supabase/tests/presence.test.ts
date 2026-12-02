import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'
import { presenceState, lastActive, ago } from '../../lib/presence'

let c: Client
const U: Record<string, string> = {}
let org = ''
const q = (sql: string, p: unknown[] = []) => c.query(sql, p)

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'adminA', 'asmA', 'outsider']) U[n] = await newUser(c, `${n}@t.dev`)
  await q('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await q(`select platform_create_organization('Nemus','nemus','AE','AED') id`)).rows[0].id
    await q(`select platform_add_member($1,$2,'Org Admin')`, [org, U.adminA])
  })
  const role = (await q(`select id from roles where org_id=$1 and name='Area Sales Manager'`, [org])).rows[0].id
  await q(`insert into memberships (org_id,user_id,role_id,status) values ($1,$2,$3,'active')`, [org, U.asmA, role])
  await q(`update memberships set status='active' where user_id=$1`, [U.adminA])
  await q(`update auth.users set last_sign_in_at = '2026-11-20T10:00:00Z' where id=$1`, [U.asmA])
})
afterAll(async () => { await c.end() })

describe('presence in the database', () => {
  it('shows a member their Auth sign-in time before they ever send a heartbeat', async () => {
    const r = await asUser(c, U.adminA, () => q('select * from team_presence($1)', [org]))
    const asm = r.rows.find(x => x.user_id === U.asmA)
    expect(new Date(asm.last_login_at).toISOString()).toBe('2026-11-20T10:00:00.000Z')
    expect(asm.last_seen_at).toBeNull()
  })
  it('a heartbeat records the caller only, and is limited to one write a minute', async () => {
    await asUserCommit(c, U.asmA, () => q('select touch_presence()'))
    const a = (await q('select last_seen_at from user_presence where user_id=$1', [U.asmA])).rows[0].last_seen_at
    await asUserCommit(c, U.asmA, () => q('select touch_presence()'))
    const b = (await q('select last_seen_at from user_presence where user_id=$1', [U.asmA])).rows[0].last_seen_at
    expect(+b).toBe(+a)
    expect((await q('select count(*)::int n from user_presence')).rows[0].n).toBe(1)
    await q(`update user_presence set last_seen_at = now() - interval '2 minutes' where user_id=$1`, [U.asmA])
    await asUserCommit(c, U.asmA, () => q('select touch_presence()'))
    const d = (await q('select last_seen_at from user_presence where user_id=$1', [U.asmA])).rows[0].last_seen_at
    expect(+d).toBeGreaterThan(Date.now() - 60000)
  })
  it('only someone with users.manage can read presence', async () => {
    expect((await asUser(c, U.asmA, () => q('select * from team_presence($1)', [org]))).rows).toHaveLength(0)
    expect((await asUser(c, U.outsider, () => q('select * from team_presence($1)', [org]))).rows).toHaveLength(0)
    expect((await asUser(c, U.adminA, () => q('select * from team_presence($1)', [org]))).rows.length).toBe(2)
  })
  it('the table itself cannot be read or written through the API', async () => {
    await asUser(c, U.adminA, () => denied(c, () => q('select * from user_presence')))
    await asUser(c, U.asmA, () => denied(c, () => q('update user_presence set last_seen_at = now()')))
  })
  it('an anonymous caller cannot send a heartbeat', async () => {
    await asUser(c, null, () => denied(c, () => q('select touch_presence()')))
  })
})

describe('presence helpers', () => {
  const now = Date.parse('2026-12-02T10:00:00Z')
  it('online only within five minutes of activity', () => {
    expect(presenceState('2026-12-02T09:57:00Z', null, now)).toBe('online')
    expect(presenceState('2026-12-02T09:50:00Z', null, now)).toBe('recent')
  })
  it('recent within 7 days, away after, never when nothing is recorded', () => {
    expect(presenceState(null, '2026-11-30T10:00:00Z', now)).toBe('recent')
    expect(presenceState(null, '2026-11-19T10:00:00Z', now)).toBe('away')
    expect(presenceState(null, null, now)).toBe('never')
  })
  it('picks the later of last activity and last login', () => {
    expect(lastActive('2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z')).toBe('2026-12-02T00:00:00.000Z')
    expect(lastActive(null, null)).toBeNull()
  })
  it('words the time since', () => {
    expect(ago('2026-12-02T09:59:40Z', now)).toBe('just now')
    expect(ago('2026-12-02T07:00:00Z', now)).toBe('3 hours ago')
    expect(ago('2026-11-19T10:00:00Z', now)).toBe('13 days ago')
  })
})
