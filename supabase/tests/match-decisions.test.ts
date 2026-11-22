import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, newUser } from './helpers'

let c: Client
let admin = '', viewer = '', outsider = '', org = '', other = '', file = ''
const role = async (o: string, n: string) => (await c.query('select id from roles where org_id=$1 and name=$2', [o, n])).rows[0].id as string

beforeAll(async () => {
  c = await resetDatabase()
  const platform = await newUser(c, 'p@t.dev'); admin = await newUser(c, 'a@t.dev'); viewer = await newUser(c, 'v@t.dev'); outsider = await newUser(c, 'o@t.dev')
  await c.query('insert into platform_admins (user_id) values ($1)', [platform])
  await asUserCommit(c, platform, async () => {
    org = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id
    other = (await c.query(`select platform_create_organization('Other','other','IN','INR') id`)).rows[0].id
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org, admin])
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [other, outsider])
  })
  await asUserCommit(c, admin, async () => { await c.query('select activate_my_memberships()') })
  await asUserCommit(c, outsider, async () => { await c.query('select activate_my_memberships()') })
  await c.query(`insert into memberships (org_id,user_id,role_id,status) values ($1,$2,$3,'active')`, [org, viewer, await role(org, 'Viewer')])
  const d = (await c.query(`insert into distributors (org_id,name,country) values ($1,'Dist','IN') returning id`, [org])).rows[0].id
  file = (await c.query(`insert into statement_files (org_id,distributor_id,filename,storage_path,sha256,period_start,period_end) values ($1,$2,'f.pdf','x','h1','2026-01-01','2026-01-31') returning id`, [org, d])).rows[0].id
})
afterAll(async () => { await c.end() })

const ins = `insert into statement_match_decisions (org_id,file_id,kind,key,label,decision) values ($1,$2,'product','I01|ITEM','x','accepted')`

describe('statement match decisions (draft)', () => {
  it('a statements uploader can save and update a draft', async () => {
    await asUser(c, admin, async () => {
      await c.query(ins, [org, file])
      await c.query(`update statement_match_decisions set decision='rejected' where file_id=$1`, [file])
      expect((await c.query('select decision from statement_match_decisions')).rows[0].decision).toBe('rejected')
    })
  })
  it('the same row cannot be stored twice', async () => {
    await c.query(ins, [org, file])
    await expect(c.query(ins, [org, file])).rejects.toThrow()
    await c.query('delete from statement_match_decisions')
  })
  it('a viewer cannot write, another tenant cannot read', async () => {
    await c.query(ins, [org, file])
    await asUser(c, viewer, async () => { await expect(c.query(ins.replace('I01|ITEM', 'Z'), [org, file])).rejects.toThrow() })
    await asUser(c, outsider, async () => { expect((await c.query('select 1 from statement_match_decisions')).rowCount).toBe(0) })
    await c.query('delete from statement_match_decisions')
  })
  it('is removed together with its file', async () => {
    await c.query(ins, [org, file])
    await c.query('delete from statement_files where id=$1', [file])
    expect((await c.query('select 1 from statement_match_decisions')).rowCount).toBe(0)
  })
})
