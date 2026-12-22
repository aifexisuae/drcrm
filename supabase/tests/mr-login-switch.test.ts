import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUserCommit, newUser } from './helpers'
import { mrLoginOn } from '../../lib/workflow'

let c: Client
const U: Record<string, string> = {}
let org = ''
const q = (sql: string, p: unknown[] = []) => c.query(sql, p)
const applies = async (step: string) => (await q('select applies from workflow_rule($1,$2,100)', [org, step])).rows[0].applies as boolean

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'adminA']) U[n] = await newUser(c, `${n}@t.dev`)
  await q('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await q(`select platform_create_organization('Nemus','nemus','AE','AED') id`)).rows[0].id
    await q(`select platform_add_member($1,$2,'Org Admin')`, [org, U.adminA])
  })
  await q(`update memberships set status='active' where user_id=$1`, [U.adminA])
})
afterAll(async () => { await c.end() })

describe('MR login approval switch', () => {
  it('is off by default, so the MR step never applies and ASM still does', async () => {
    expect((await q('select mr_login_approval from organizations where id=$1', [org])).rows[0].mr_login_approval).toBe(false)
    expect(await applies('mr')).toBe(false)
    expect(await applies('asm')).toBe(true)
  })

  it('stays off even when an old MR row says enabled', async () => {
    await q(`insert into org_workflow_settings (org_id, step, enabled) values ($1,'mr',true) on conflict (org_id, step) do update set enabled=true`, [org])
    expect(await applies('mr')).toBe(false)
  })

  it('ASM cannot be switched off while the MR step is unavailable', async () => {
    await expect(asUserCommit(c, U.adminA, async () => {
      await q(`insert into org_workflow_settings (org_id, step, enabled) values ($1,'asm',false) on conflict (org_id, step) do update set enabled=false`, [org])
    })).rejects.toThrow(/At least one/)
  })

  it('switching it on brings the MR step back; ASM may then be off', async () => {
    await q('update organizations set mr_login_approval=true where id=$1', [org])
    expect(await applies('mr')).toBe(true)
    await asUserCommit(c, U.adminA, async () => {
      await q(`insert into org_workflow_settings (org_id, step, enabled) values ($1,'asm',false) on conflict (org_id, step) do update set enabled=false`, [org])
    })
    expect(await applies('asm')).toBe(false)
  })

  it('the app treats only an explicit true as on', () => {
    expect(mrLoginOn({ mr_login_approval: true })).toBe(true)
    expect(mrLoginOn({ mr_login_approval: false })).toBe(false)
    expect(mrLoginOn({})).toBe(false)
    expect(mrLoginOn(null)).toBe(false)
  })
})
