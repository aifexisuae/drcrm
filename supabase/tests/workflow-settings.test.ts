import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'

let c: Client
const U: Record<string, string> = {}
let org = '', doc = ''
const q = (sql: string, p: unknown[] = []) => c.query(sql, p)
const role = async (name: string) => (await q('select id from roles where org_id=$1 and name=$2', [org, name])).rows[0].id as string
const setRule = (step: string, patch: Record<string, unknown>) => asUserCommit(c, U.adminA, async () => {
  const cols = Object.keys(patch)
  await q(`insert into org_workflow_settings (org_id, step, ${cols.join(',')}) values ($1,$2,${cols.map((_, i) => '$' + (i + 3)).join(',')})
           on conflict (org_id, step) do update set ${cols.map((k, i) => `${k}=$${i + 3}`).join(',')}`, [org, step, ...cols.map(k => patch[k])])
})
const resetRules = () => q('delete from org_workflow_settings where org_id=$1', [org])
const newAdvance = async (by: string, ref: string, amount: number) => {
  let id = ''
  await asUserCommit(c, by, async () => {
    id = (await q(`insert into advances (org_id,doctor_id,amount,currency,paid_on,mode,reference) values ($1,$2,$3,'AED','2026-07-15','bank',$4) returning id`, [org, doc, amount, ref])).rows[0].id
  })
  return id
}

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'adminA', 'financeA', 'financeB', 'complianceA', 'salesops', 'asmA']) U[n] = await newUser(c, `${n}@t.dev`)
  await q('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await q(`select platform_create_organization('Nemus','nemus','AE','AED') id`)).rows[0].id
    await q(`select platform_add_member($1,$2,'Org Admin')`, [org, U.adminA])
  })
  await q('update organizations set mr_login_approval=true where id=$1', [org])   // these tests cover the MR step, which is off unless this switch is on
  for (const [u, r] of [['financeA', 'Finance Manager'], ['financeB', 'Finance Manager'], ['complianceA', 'Compliance Officer'], ['salesops', 'Sales Operations'], ['asmA', 'Area Sales Manager']])
    await q(`insert into memberships (org_id,user_id,role_id,status) values ($1,$2,$3,'active')`, [org, U[u], await role(r)])
  await q(`update memberships set status='active' where user_id=$1`, [U.adminA])
  doc = (await q(`insert into doctors (org_id,code,name,country,asm_user_id) values ($1,'D1','Dr Layla','AE',$2) returning id`, [org, U.asmA])).rows[0].id
})
afterAll(async () => { await c.end() })

describe('configurable maker-checker', () => {
  it('defaults match the old fixed behaviour: the maker cannot approve', async () => {
    const adv = await newAdvance(U.financeA, 'PV-A', 1000)
    await asUser(c, U.financeA, () => denied(c, async () => q(`update advances set status='approved' where id=$1`, [adv]), /check|violates/))
  })

  it('only Org Admin can change the rules; others can read them', async () => {
    await asUser(c, U.financeA, () => denied(c, async () => q(`insert into org_workflow_settings (org_id, step) values ($1,'advance')`, [org]), /row-level security/))
    await setRule('advance', { allow_self_approval: true })
    const seen = await asUser(c, U.financeA, async () => (await q('select step from org_workflow_settings where org_id=$1', [org])).rows)
    expect(seen).toEqual([{ step: 'advance' }])
  })

  it('self-approval switched on lets the maker approve', async () => {
    await setRule('advance', { allow_self_approval: true })
    const adv = await newAdvance(U.financeA, 'PV-B', 1000)
    await asUserCommit(c, U.financeA, async () => { await q(`update advances set status='approved' where id=$1`, [adv]) })
    expect((await q('select status, approved_by from advances where id=$1', [adv])).rows[0]).toEqual({ status: 'approved', approved_by: U.financeA })
    await resetRules()
  })

  it('amount threshold: small advances need no second person, large ones do', async () => {
    await setRule('advance', { threshold_amount: 5000 })
    const small = await newAdvance(U.financeA, 'PV-S', 5000)
    await asUserCommit(c, U.financeA, async () => { await q(`update advances set status='approved' where id=$1`, [small]) })
    const big = await newAdvance(U.financeA, 'PV-L', 5001)
    await asUser(c, U.financeA, () => denied(c, async () => q(`update advances set status='approved' where id=$1`, [big]), /check|violates/))
    await asUserCommit(c, U.financeB, async () => { await q(`update advances set status='approved' where id=$1`, [big]) })
    await resetRules()
  })

  it('switching a step off lets one person complete it', async () => {
    await setRule('advance', { enabled: false })
    const adv = await newAdvance(U.financeA, 'PV-OFF', 1000)
    await asUserCommit(c, U.financeA, async () => { await q(`update advances set status='approved' where id=$1`, [adv]) })
    await resetRules()
  })

  it('role restriction: only the chosen role may approve', async () => {
    await setRule('advance', { approver_role_id: await role('Compliance Officer') })
    const adv = await newAdvance(U.financeA, 'PV-R', 1000)
    await asUser(c, U.financeB, () => denied(c, async () => q(`update advances set status='approved' where id=$1`, [adv]), /Compliance Officer role/))
    await resetRules()
  })

  it('two approvals: the status cannot change until a second distinct approver has been recorded', async () => {
    await setRule('commitment', { approvals_required: 2 })
    let com = ''
    await asUserCommit(c, U.asmA, async () => {
      com = (await q(`insert into commitments (org_id,doctor_id,percentage,start_date) values ($1,$2,10,'2026-07-01') returning id`, [org, doc])).rows[0].id
    })
    await asUser(c, U.complianceA, () => denied(c, async () => q(`update commitments set status='approved' where id=$1`, [com]), /needs 2 approvals; 0 recorded/))
    const first = await asUserCommit(c, U.complianceA, async () => (await q(`select workflow_approve_step($1,'commitment',$2) r`, [org, com])).rows[0].r)
    expect(first).toEqual({ need: 2, have: 1, done: false })
    // the same person again does not count twice
    const again = await asUserCommit(c, U.complianceA, async () => (await q(`select workflow_approve_step($1,'commitment',$2) r`, [org, com])).rows[0].r)
    expect(again.have).toBe(1)
    await asUser(c, U.complianceA, () => denied(c, async () => q(`update commitments set status='approved' where id=$1`, [com]), /needs 2 approvals; 1 recorded/))
    const second = await asUserCommit(c, U.adminA, async () => (await q(`select workflow_approve_step($1,'commitment',$2) r`, [org, com])).rows[0].r)
    expect(second).toEqual({ need: 2, have: 2, done: true })
    await asUserCommit(c, U.adminA, async () => { await q(`update commitments set status='approved' where id=$1`, [com]) })
    // the maker's own approval never counts toward the total
    const adv = await newAdvance(U.financeA, 'PV-2', 1000)
    await setRule('advance', { approvals_required: 2 })
    const mine = await asUser(c, U.financeA, () => denied(c, async () => q(`select workflow_approve_step($1,'advance',$2)`, [org, adv]), /check constraint/))
    expect(mine).toBeUndefined()
    await resetRules()
  })

  it('bulk helper returns only the records that reached the required number', async () => {
    await setRule('advance', { approvals_required: 2 })
    const a1 = await newAdvance(U.financeA, 'PV-M1', 100), a2 = await newAdvance(U.financeA, 'PV-M2', 100)
    const r1 = await asUserCommit(c, U.financeB, async () => (await q(`select workflow_approve_many($1,'advance',$2::uuid[]) r`, [org, [a1, a2]])).rows[0].r)
    expect(r1).toEqual([])
    const r2 = await asUserCommit(c, U.complianceA, async () => (await q(`select workflow_approve_many($1,'advance',$2::uuid[]) r`, [org, [a1]])).rows[0].r)
    expect(r2).toEqual([a1])
    await resetRules()
  })

  it('guards on the settings themselves', async () => {
    await asUser(c, U.adminA, () => denied(c, async () => q(`insert into org_workflow_settings (org_id,step,enabled) values ($1,'payment',false)`, [org]), /check/))
    await asUser(c, U.adminA, () => denied(c, async () => q(`insert into org_workflow_settings (org_id,step,allow_self_approval) values ($1,'payment',true)`, [org]), /check/))
    await asUser(c, U.adminA, () => denied(c, async () => q(`insert into org_workflow_settings (org_id,step,threshold_amount) values ($1,'commitment',100)`, [org]), /check/))
    await asUser(c, U.adminA, () => denied(c, async () => q(`insert into org_workflow_settings (org_id,step,approvals_required) values ($1,'mr',2)`, [org]), /check/))
    await setRule('asm', { enabled: false })
    await asUser(c, U.adminA, () => denied(c, async () => q(`insert into org_workflow_settings (org_id,step,enabled) values ($1,'mr',false)`, [org]), /At least one of MR/))
    await resetRules()
  })

  it('every change to the settings is in the audit log', async () => {
    await setRule('advance', { threshold_amount: 777 })
    const rows = (await q(`select action, entity from audit_log where org_id=$1 and entity='org_workflow_settings' order by id desc limit 1`, [org])).rows
    expect(rows.length).toBe(1)
    await resetRules()
  })
})

describe('configurable settlement steps', () => {
  let com = '', rv = '', ph = ''
  let seq = 0
  const mk = async (payable: number, by: string) => (await q(
    `insert into settlements (org_id,doctor_id,period_start,period_end,currency,rule_version_id,commitment_id,percentage,payable,created_by)
     values ($1,$2,'2026-07-01'::date + $7::int,'2026-07-01'::date + $7::int,'AED',$3,$4,10,$5,$6) returning id`, [org, doc, rv, com, payable, by, ++seq])).rows[0].id as string

  beforeAll(async () => {
    rv = (await q(`select id from rule_versions where org_id=$1 and status='active'`, [org])).rows[0].id
    com = (await q(`insert into commitments (org_id,doctor_id,percentage,start_date,status,approved_by,version) values ($1,$2,10,'2026-07-01','approved',$3,99) returning id`, [org, doc, U.complianceA])).rows[0].id
    ph = ''
  })

  it('under the verification threshold the settlement skips ASM and MR', async () => {
    await setRule('asm', { threshold_amount: 10000 }); await setRule('mr', { threshold_amount: 10000 })
    const small = await mk(5000, U.financeA), big = await mk(20000, U.financeA)
    await q(`update settlements set status='pending_verification' where id=$1`, [small])
    await q(`update settlements set status='pending_verification' where id=$1`, [big])
    expect((await q('select status from settlements where id=$1', [small])).rows[0].status).toBe('verified')
    expect((await q('select status from settlements where id=$1', [big])).rows[0].status).toBe('pending_verification')
    await resetRules()
  })

  it('with ASM switched off, the MR confirmation alone verifies', async () => {
    await setRule('asm', { enabled: false })
    const id = await mk(1000, U.financeA)
    await q(`update settlements set status='pending_verification' where id=$1`, [id])
    await q(`insert into settlement_approvals (org_id,settlement_id,step,decision,user_id) values ($1,$2,'mr','approved',$3)`, [org, id, U.salesops])
    expect((await q('select status from settlements where id=$1', [id])).rows[0].status).toBe('verified')
    await resetRules()
  })

  it('settlement approval: maker blocked by default, allowed when the organisation allows it; payment stays locked', async () => {
    const id = await mk(1000, U.financeA)
    await q(`update settlements set status='pending_verification' where id=$1`, [id])
    for (const st of ['asm', 'mr']) await q(`insert into settlement_approvals (org_id,settlement_id,step,decision,user_id) values ($1,$2,$3,'approved',$4)`, [org, id, st, U.salesops])
    await q(`insert into country_rule_packs (org_id,country,status,approved_by) values ($1,'AE','approved',$2)`, [org, U.complianceA]).catch(() => {})
    await asUser(c, U.financeA, () => denied(c, async () => q(`update settlements set status='approved' where id=$1`, [id]), /creator cannot approve/))
    await setRule('settlement', { allow_self_approval: true })
    await asUserCommit(c, U.financeA, async () => { await q(`update settlements set status='approved' where id=$1`, [id]) })
    expect((await q('select approved_by from settlements where id=$1', [id])).rows[0].approved_by).toBe(U.financeA)
    // the maker/approver can still not authorise payment
    await asUser(c, U.financeA, () => denied(c, async () => q(`update settlements set authorised_by=$2 where id=$1`, [id, U.financeA]), /someone other than the maker and the approver/))
    await resetRules()
  })

  it('workflow_applies: not ticked means no approval is needed; ticked means it is; a threshold exempts small amounts', async () => {
    const adv = await newAdvance(U.financeA, 'PV-APPLIES', 1000)
    const applies = (step: string, id: string) => asUser(c, U.financeA, async () => (await q(`select workflow_applies($1,$2,$3) a`, [org, step, id])).rows[0].a as boolean)
    await setRule('advance', { enabled: false })
    expect(await applies('advance', adv)).toBe(false)
    await setRule('advance', { enabled: true, threshold_amount: 5000 })
    expect(await applies('advance', adv)).toBe(false)     // 1000 is under the 5000 threshold
    await setRule('advance', { threshold_amount: 500 })
    expect(await applies('advance', adv)).toBe(true)
    await resetRules()
    expect(await applies('advance', adv)).toBe(true)      // no setting saved: the check applies by default
  })
})
