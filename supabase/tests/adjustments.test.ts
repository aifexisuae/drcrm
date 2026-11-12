import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'

let c: Client
const U: Record<string, string> = {}
let org = '', doc = '', rule = '', com = '', st = '', adj = ''
const q = (sql: string, p: unknown[] = []) => c.query(sql, p)
const role = async (name: string) => (await q('select id from roles where org_id=$1 and name=$2', [org, name])).rows[0].id as string

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'salesops', 'financeA', 'financeB', 'compliance', 'asm']) U[n] = await newUser(c, `${n}@adj.dev`)
  await q('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => { org = (await q(`select platform_create_organization('Nemus','nemus','AE','AED') id`)).rows[0].id })
  for (const [u, r] of [['salesops', 'Sales Operations'], ['financeA', 'Finance Manager'], ['financeB', 'Finance Manager'], ['compliance', 'Compliance Officer'], ['asm', 'Area Sales Manager']])
    await q(`insert into memberships (org_id,user_id,role_id,status) values ($1,$2,$3,'active')`, [org, U[u], await role(r)])
  doc = (await q(`insert into doctors (org_id,code,name,country,asm_user_id) values ($1,'D1','Dr Layla','AE',$2) returning id`, [org, U.asm])).rows[0].id
  rule = (await q(`select id from rule_versions where org_id=$1 and status='active'`, [org])).rows[0].id
  await asUserCommit(c, U.asm, async () => { com = (await q(`insert into commitments (org_id,doctor_id,percentage,start_date) values ($1,$2,5,'2026-07-01') returning id`, [org, doc])).rows[0].id })
  await asUserCommit(c, U.compliance, async () => { await q(`update commitments set status='approved' where id=$1`, [com]) })
  await asUserCommit(c, U.salesops, async () => {
    st = (await q(`insert into settlements (org_id,doctor_id,period_start,period_end,currency,rule_version_id,commitment_id,percentage) values ($1,$2,'2026-07-01','2026-07-31','AED',$3,$4,5) returning id`, [org, doc, rule, com])).rows[0].id
  })
})
afterAll(async () => { await c.end() })

describe('manual adjustments (migration 9)', () => {
  it('can be proposed while the settlement is a draft, with the proposer stamped by the database', async () => {
    await asUserCommit(c, U.salesops, async () => {
      adj = (await q(`insert into manual_adjustments (org_id,settlement_id,amount,reason,evidence_path,proposed_by) values ($1,$2,500,'Damaged stock write-off','o/adj/x.pdf',$3) returning id`, [org, st, U.financeA])).rows[0].id
    })
    expect((await q('select proposed_by from manual_adjustments where id=$1', [adj])).rows[0].proposed_by).toBe(U.salesops)
  })
  it('a reason and evidence are mandatory', async () => {
    await asUser(c, U.salesops, () => denied(c, async () => q(`insert into manual_adjustments (org_id,settlement_id,amount,reason,evidence_path) values ($1,$2,5,'x','p')`, [org, st]), /check|violates/))
  })
  it('the proposer cannot approve; a different approver can and is stamped by the database', async () => {
    await asUser(c, U.salesops, () => denied(c, async () => q(`update manual_adjustments set status='approved' where id=$1`, [adj]), /row-level|check|violates|0 rows|denied/).catch(async () => {
      expect((await q('select status from manual_adjustments where id=$1', [adj])).rows[0].status).toBe('pending')
    }))
    await asUserCommit(c, U.financeA, async () => { await q(`update manual_adjustments set status='approved', approved_by=$2 where id=$1`, [adj, U.salesops]) })
    expect((await q('select approved_by from manual_adjustments where id=$1', [adj])).rows[0].approved_by).toBe(U.financeA)
  })
  it('an approved adjustment is frozen', async () => {
    await asUser(c, U.financeB, () => denied(c, async () => q(`update manual_adjustments set amount=1 where id=$1`, [adj]), /frozen/))
  })
  it('cannot be proposed once the settlement is no longer a draft', async () => {
    await q(`select set_config('app.system_transition','on',false)`)
    await q(`update settlements set status='void' where id=$1`, [st])
    await q(`select set_config('app.system_transition','off',false)`)
    await asUser(c, U.salesops, () => denied(c, async () => q(`insert into manual_adjustments (org_id,settlement_id,amount,reason,evidence_path) values ($1,$2,5,'late change','p')`, [org, st]), /draft/))
  })
})
