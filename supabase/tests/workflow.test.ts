import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'

let c: Client
const U: Record<string, string> = {}
let org = '', doc = '', ph1 = '', ph2 = '', dist = '', rule = '', commitment = '', file = ''
let line1 = '', line2 = ''
let advance = '', settlement = ''

const role = async (name: string) => (await c.query('select id from roles where org_id=$1 and name=$2', [org, name])).rows[0].id as string
const q = (sql: string, p: unknown[] = []) => c.query(sql, p)
const status = async () => (await q('select status from settlements where id=$1', [settlement])).rows[0].status as string

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'adminA', 'asmA', 'mrA', 'salesops', 'financeA', 'financeB', 'complianceA']) U[n] = await newUser(c, `${n}@t.dev`)
  await q('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await q(`select platform_create_organization('Nemus','nemus','AE','AED') id`)).rows[0].id
    await q(`select platform_add_member($1,$2,'Org Admin')`, [org, U.adminA])
  })
  for (const [u, r] of [['asmA', 'Area Sales Manager'], ['mrA', 'Medical Representative'], ['salesops', 'Sales Operations'],
    ['financeA', 'Finance Manager'], ['financeB', 'Finance Manager'], ['complianceA', 'Compliance Officer']])
    await q(`insert into memberships (org_id,user_id,role_id,status) values ($1,$2,$3,'active')`, [org, U[u], await role(r)])
  await q(`update memberships set status='active' where user_id=$1`, [U.adminA])

  dist = (await q(`insert into distributors (org_id,name) values ($1,'Gulf Med') returning id`, [org])).rows[0].id
  doc = (await q(`insert into doctors (org_id,code,name,country,mr_user_id,asm_user_id) values ($1,'D1','Dr Layla','AE',$2,$3) returning id`, [org, U.mrA, U.asmA])).rows[0].id
  ph1 = (await q(`insert into pharmacies (org_id,code,registered_name,country) values ($1,'P1','Al Noor','AE') returning id`, [org])).rows[0].id
  ph2 = (await q(`insert into pharmacies (org_id,code,registered_name,country) values ($1,'P2','Corniche','AE') returning id`, [org])).rows[0].id
  rule = (await q(`select id from rule_versions where org_id=$1 and status='active'`, [org])).rows[0].id
  file = (await q(`insert into statement_files (org_id,distributor_id,filename,storage_path,sha256,period_start,period_end)
                   values ($1,$2,'jul.xlsx','p','h1','2026-07-01','2026-09-30') returning id`, [org, dist])).rows[0].id
  const ins = async (key: string, ph: string, v: number) => (await q(
    `insert into statement_lines (org_id,file_id,distributor_id,line_no,doc_type,invoice_ref,txn_date,pharmacy_name_raw,value,currency,collected_value,pharmacy_id,match_status,dedupe_key)
     values ($1,$2,$3,1,'invoice',$4,'2026-08-01','x',$5,'AED',$5,$6,'matched',$4) returning id`, [org, file, dist, key, v, ph])).rows[0].id
  line1 = await ins('INV-1', ph1, 200000)
  line2 = await ins('INV-2', ph2, 300000)
})
afterAll(async () => { await c.end() })

describe('maker-checker on commitments, advances and rules', () => {
  it('the creator column cannot be spoofed and the creator cannot approve their own commitment', async () => {
    await asUserCommit(c, U.asmA, async () => {
      commitment = (await q(`insert into commitments (org_id,doctor_id,percentage,start_date,created_by) values ($1,$2,10,'2026-07-01',$3) returning id`, [org, doc, U.complianceA])).rows[0].id
    })
    expect((await q('select created_by from commitments where id=$1', [commitment])).rows[0].created_by).toBe(U.asmA)
    await asUser(c, U.asmA, () => denied(c, async () => q(`update commitments set status='approved' where id=$1`, [commitment]), /row-level security|permission|check/))
  })
  it('a different approver approves, and the record is then frozen', async () => {
    await asUserCommit(c, U.complianceA, async () => { await q(`update commitments set status='approved' where id=$1`, [commitment]) })
    const r = (await q('select approved_by, approved_at from commitments where id=$1', [commitment])).rows[0]
    expect(r.approved_by).toBe(U.complianceA); expect(r.approved_at).not.toBeNull()
    await asUser(c, U.complianceA, () => denied(c, async () => q(`update commitments set percentage=50 where id=$1`, [commitment]), /frozen/))
  })
  it('approved_by cannot be set by hand', async () => {
    await asUser(c, U.asmA, () => denied(c, async () => q(`update commitments set approved_by=$2 where id=$1`, [commitment, U.asmA]), /row-level security|system-managed|frozen/))
  })
  it('advances: approved by a second person, and over-application is refused', async () => {
    await asUserCommit(c, U.financeA, async () => {
      advance = (await q(`insert into advances (org_id,doctor_id,amount,currency,paid_on,mode,reference) values ($1,$2,20000,'AED','2026-07-15','bank','PV-1') returning id`, [org, doc])).rows[0].id
    })
    await asUser(c, U.financeA, () => denied(c, async () => q(`update advances set status='approved' where id=$1`, [advance]), /check|violates/))
    await asUserCommit(c, U.financeB, async () => { await q(`update advances set status='approved' where id=$1`, [advance]) })
    await asUser(c, U.financeB, () => denied(c, async () => q(`insert into advances (org_id,doctor_id,amount,currency,paid_on,mode,reference) values ($1,$2,5,'AED','2026-07-16','bank','PV-1')`, [org, doc]), /unique|duplicate/))
  })
  it('a rule version needs a second approver, supersedes the previous one and freezes', async () => {
    let v2 = ''
    await asUserCommit(c, U.financeA, async () => {
      v2 = (await q(`insert into rule_versions (org_id,version,business_base) values ($1,2,'collections') returning id`, [org])).rows[0].id
    })
    await asUser(c, U.financeA, () => denied(c, async () => q(`update rule_versions set status='active' where id=$1`, [v2]), /check|violates/))
    await asUserCommit(c, U.complianceA, async () => { await q(`update rule_versions set status='active' where id=$1`, [v2]) })
    expect((await q(`select version,status from rule_versions where org_id=$1 order by version`, [org])).rows).toEqual([
      { version: 1, status: 'superseded' }, { version: 2, status: 'active' }])
    await asUser(c, U.financeA, () => denied(c, async () => q(`update rule_versions set business_base='gross' where id=$1`, [v2]), /frozen|row-level/))
    // keep the original base for the settlement scenario
    await q(`update rule_versions set status='pending' where id=$1`, [v2]).catch(() => {})
  })
})

describe('evidence and de-duplication', () => {
  it('the same distributor invoice line cannot be counted twice', async () => {
    await denied(c, async () => q(
      `insert into statement_lines (org_id,file_id,distributor_id,line_no,doc_type,invoice_ref,txn_date,pharmacy_name_raw,value,currency,dedupe_key)
       values ($1,$2,$3,9,'invoice','INV-1','2026-08-01','x',1,'AED','INV-1')`, [org, file, dist]), /unique|duplicate/)
  })
  it('the same file cannot be uploaded twice', async () => {
    await denied(c, async () => q(
      `insert into statement_files (org_id,distributor_id,filename,storage_path,sha256,period_start,period_end) values ($1,$2,'again.xlsx','p','h1','2026-07-01','2026-09-30')`, [org, dist]), /unique|duplicate/)
  })
})

describe('settlement workflow and mandatory controls', () => {
  it('sales ops drafts a settlement; one statement line can feed only one settlement', async () => {
    // Active rule is v2 in this scenario if the revert above failed; read the real active one.
    const active = (await q(`select id from rule_versions where org_id=$1 and status='active'`, [org])).rows[0]?.id ?? rule
    await asUserCommit(c, U.salesops, async () => {
      settlement = (await q(`insert into settlements (org_id,doctor_id,period_start,period_end,currency,rule_version_id,commitment_id,percentage,eligible_business,entitlement,payable)
        values ($1,$2,'2026-07-01','2026-09-30','AED',$3,$4,10,500000,50000,50000) returning id`, [org, doc, active, commitment])).rows[0].id
      await q(`insert into settlement_lines (org_id,settlement_id,line_id,pharmacy_id,gross,eligible) values ($1,$2,$3,$4,200000,200000),($1,$2,$5,$6,300000,300000)`, [org, settlement, line1, ph1, line2, ph2])
    })
    await asUser(c, U.salesops, () => denied(c, async () => q(
      `insert into settlements (org_id,doctor_id,period_start,period_end,currency,rule_version_id,commitment_id,percentage) values ($1,$2,'2026-07-01','2026-09-30','AED',$3,$4,10)`, [org, doc, active, commitment]), /unique|duplicate/))
    expect((await q('select created_by from settlements where id=$1', [settlement])).rows[0].created_by).toBe(U.salesops)
  })
  it('the advance is deducted once and never more than its amount', async () => {
    await asUserCommit(c, U.salesops, async () => {
      await q(`insert into advance_applications (org_id,advance_id,settlement_id,amount) values ($1,$2,$3,20000)`, [org, advance, settlement])
      await q(`update settlements set advances_applied=20000, payable=30000 where id=$1`, [settlement])
    })
    await asUser(c, U.salesops, () => denied(c, async () => q(`insert into advance_applications (org_id,advance_id,settlement_id,amount) values ($1,$2,$3,1)`, [org, advance, settlement]), /unique|over-applied/))
  })
  it('cannot approve or pay a draft; cannot verify without ASM and MR', async () => {
    await asUser(c, U.financeA, () => denied(c, async () => q(`update settlements set status='approved' where id=$1`, [settlement]), /Illegal status transition/))
    await asUserCommit(c, U.salesops, async () => { await q(`update settlements set status='pending_verification' where id=$1`, [settlement]) })
    await asUser(c, U.salesops, () => denied(c, async () => q(`update settlements set status='verified' where id=$1`, [settlement]), /only through ASM and MR/))
  })
  it('notifies the MR and ASM when verification is requested', async () => {
    const n = await q(`select user_id from notifications where type='settlement.pending_verification'`)
    expect(n.rows.map(r => r.user_id).sort()).toEqual([U.asmA, U.mrA].sort())
  })
  it('an ASM cannot record the MR decision, and a rejection needs a comment', async () => {
    await asUser(c, U.asmA, () => denied(c, async () => q(`insert into settlement_approvals (org_id,settlement_id,step,decision,user_id) values ($1,$2,'mr','approved',$3)`, [org, settlement, U.asmA]), /row-level security/))
    await asUser(c, U.asmA, () => denied(c, async () => q(`insert into settlement_approvals (org_id,settlement_id,step,decision,user_id) values ($1,$2,'asm','rejected',$3)`, [org, settlement, U.asmA]), /check/))
    await asUser(c, U.asmA, () => denied(c, async () => q(`insert into settlement_approvals (org_id,settlement_id,step,decision,user_id) values ($1,$2,'asm','approved',$3)`, [org, settlement, U.mrA]), /row-level security/))
  })
  it('a discrepancy returns the settlement to draft; resubmitting needs fresh confirmations', async () => {
    await asUserCommit(c, U.mrA, async () => { await q(`insert into settlement_approvals (org_id,settlement_id,step,decision,user_id,comment) values ($1,$2,'mr','discrepancy',$3,'Al Noor mapping is wrong')`, [org, settlement, U.mrA]) })
    expect(await status()).toBe('draft')
    await asUserCommit(c, U.salesops, async () => { await q(`update settlements set status='pending_verification' where id=$1`, [settlement]) })
    await asUserCommit(c, U.asmA, async () => { await q(`insert into settlement_approvals (org_id,settlement_id,step,decision,user_id) values ($1,$2,'asm','approved',$3)`, [org, settlement, U.asmA]) })
    expect(await status()).toBe('pending_verification')
  })
  it('both confirmations verify and lock the settlement', async () => {
    await asUserCommit(c, U.mrA, async () => { await q(`insert into settlement_approvals (org_id,settlement_id,step,decision,user_id) values ($1,$2,'mr','approved',$3)`, [org, settlement, U.mrA]) })
    expect(await status()).toBe('verified')
    expect((await q('select locked_at from settlements where id=$1', [settlement])).rows[0].locked_at).not.toBeNull()
  })
  it('figures are frozen after verification, and the advance application is locked', async () => {
    await asUser(c, U.salesops, () => denied(c, async () => q(`update settlements set payable=99999 where id=$1`, [settlement]), /locked/))
    await asUser(c, U.salesops, () => denied(c, async () => q(`delete from advance_applications where settlement_id=$1`, [settlement]), /locked/))
    await asUser(c, U.salesops, () => denied(c, async () => q(`update statement_lines set value=1 where id=$1`, [line1]), /cannot change|row-level/))
  })
  it('the creator cannot approve their own settlement; non-approvers are refused', async () => {
    await asUser(c, U.salesops, () => denied(c, async () => q(`update settlements set status='approved' where id=$1`, [settlement]), /Not allowed to approve|row-level/))
    await asUser(c, U.mrA, () => denied(c, async () => q(`update settlements set status='approved' where id=$1`, [settlement]), /row-level|Not allowed/))
  })
  it('compliance gate: cannot approve until the country has an approved rule pack', async () => {
    await asUser(c, U.financeA, () => denied(c, async () => q(`update settlements set status='approved' where id=$1`, [settlement]), /Compliance gate: no approved rule pack for AE/))
    await asUserCommit(c, U.adminA, async () => { await q(`insert into country_rule_packs (org_id,country) values ($1,'AE')`, [org]) })
    await asUser(c, U.adminA, () => denied(c, async () => q(`update country_rule_packs set status='approved' where org_id=$1`, [org]), /check|violates/))
    await asUserCommit(c, U.complianceA, async () => { await q(`update country_rule_packs set status='approved' where org_id=$1`, [org]) })
  })
  it('approval by a different person works, and notifies the people who authorise payment', async () => {
    await asUserCommit(c, U.financeA, async () => { await q(`update settlements set status='approved' where id=$1`, [settlement]) })
    expect(await status()).toBe('approved')
    expect((await q('select approved_by from settlements where id=$1', [settlement])).rows[0].approved_by).toBe(U.financeA)
    const n = await q(`select user_id from notifications where type='settlement.approved'`)
    expect(n.rows.map(r => r.user_id)).toContain(U.financeB)
  })
  it('payment: the approver cannot authorise; a third person can; a reference is mandatory', async () => {
    await asUser(c, U.financeA, () => denied(c, async () => q(`update settlements set authorised_by=$2 where id=$1`, [settlement, U.financeA]), /someone other than/))
    await asUser(c, U.financeB, () => denied(c, async () => q(`update settlements set status='paid' where id=$1`, [settlement]), /not been authorised/))
    await asUserCommit(c, U.financeB, async () => { await q(`update settlements set authorised_by=$2 where id=$1`, [settlement, U.financeB]) })
    await asUser(c, U.financeB, () => denied(c, async () => q(`update settlements set status='paid' where id=$1`, [settlement]), /payment reference is required/))
    await asUserCommit(c, U.financeB, async () => { await q(`update settlements set payment_reference='PAY-778', payment_mode='bank', status='paid' where id=$1`, [settlement]) })
    expect(await status()).toBe('paid')
  })
  it('paid settlements are final', async () => {
    await asUser(c, U.financeB, () => denied(c, async () => q(`update settlements set status='on_hold', hold_reason='x' where id=$1`, [settlement]), /final/))
  })
  it('the full lifecycle is in the immutable audit log, attributed to the real actors', async () => {
    const r = await q(`select actor_id, details->'changed'->'status'->>'new' as s from audit_log where entity='settlements' and action='update' and details->'changed' ? 'status' order by id`)
    expect(r.rows.map(x => x.s)).toEqual(['pending_verification', 'draft', 'pending_verification', 'verified', 'approved', 'paid'])
    expect(await q(`select verify_audit_chain($1) bad`, [org]).then(x => x.rows[0].bad)).toBeNull()
  })
})
