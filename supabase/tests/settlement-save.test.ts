import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'

// A01 of the audit: saving or recalculating a settlement draft is one transaction. A failure part way must leave the previous calculation untouched.
let c: Client
const U: Record<string, string> = {}
let org = '', doc = '', ph1 = '', ph2 = '', dist = '', rule = '', commitment = '', file = '', line1 = '', line2 = '', advance = '', settlement = ''
const q = (sql: string, p: unknown[] = []) => c.query(sql, p)
const role = async (name: string) => (await q('select id from roles where org_id=$1 and name=$2', [org, name])).rows[0].id as string
const header = (payable: number) => ({ rule_version_id: rule, commitment_id: commitment, currency: 'AED', percentage: 10, eligible_business: payable * 10, entitlement: payable, advances_applied: 0, other_deductions: 0, payable })
const save = (settlementId: string | null, h: object, lines: object[], advances: object[] = []) =>
  q('select save_settlement_draft($1,$2,$3,$4,$5,$6,$7,$8) id', [org, settlementId, doc, '2026-07-01', '2026-09-30', JSON.stringify(h), JSON.stringify(lines), JSON.stringify(advances)])
const counts = async () => ({
  lines: Number((await q('select count(*) n from settlement_lines where settlement_id=$1', [settlement])).rows[0].n),
  advs: Number((await q('select count(*) n from advance_applications where settlement_id=$1', [settlement])).rows[0].n),
  payable: Number((await q('select payable from settlements where id=$1', [settlement])).rows[0].payable),
})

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
  file = (await q(`insert into statement_files (org_id,distributor_id,filename,storage_path,sha256,period_start,period_end) values ($1,$2,'jul.xlsx','p','h1','2026-07-01','2026-09-30') returning id`, [org, dist])).rows[0].id
  const ins = async (key: string, ph: string, v: number) => (await q(
    `insert into statement_lines (org_id,file_id,distributor_id,line_no,doc_type,invoice_ref,txn_date,pharmacy_name_raw,value,currency,collected_value,pharmacy_id,match_status,dedupe_key)
     values ($1,$2,$3,1,'invoice',$4,'2026-08-01','x',$5,'AED',$5,$6,'matched',$4) returning id`, [org, file, dist, key, v, ph])).rows[0].id
  line1 = await ins('INV-1', ph1, 200000); line2 = await ins('INV-2', ph2, 300000)
  await asUserCommit(c, U.asmA, async () => {
    commitment = (await q(`insert into commitments (org_id,doctor_id,percentage,start_date) values ($1,$2,10,'2026-07-01') returning id`, [org, doc])).rows[0].id
  })
  await asUserCommit(c, U.complianceA, async () => { await q(`update commitments set status='approved' where id=$1`, [commitment]) })
  await asUserCommit(c, U.financeA, async () => {
    advance = (await q(`insert into advances (org_id,doctor_id,amount,currency,paid_on,mode,reference) values ($1,$2,20000,'AED','2026-07-15','bank','PV-1') returning id`, [org, doc])).rows[0].id
  })
  await asUserCommit(c, U.financeB, async () => { await q(`update advances set status='approved' where id=$1`, [advance]) })
})
afterAll(async () => { await c.end() })

const L = (line: string, ph: string, v: number) => ({ line_id: line, pharmacy_id: ph, gross: v, returns: 0, collected: v, eligible: v })

describe('save_settlement_draft: all or nothing', () => {
  it('creates a draft with its lines and advance applications together', async () => {
    await asUserCommit(c, U.salesops, async () => {
      settlement = (await save(null, header(50000), [L(line1, ph1, 200000), L(line2, ph2, 300000)], [{ advance_id: advance, amount: 20000 }])).rows[0].id
    })
    expect(await counts()).toEqual({ lines: 2, advs: 1, payable: 50000 })
  })
  it('a recalculation replaces header, lines and advances together', async () => {
    await asUserCommit(c, U.salesops, async () => { await save(settlement, header(20000), [L(line1, ph1, 200000)], []) })
    expect(await counts()).toEqual({ lines: 1, advs: 0, payable: 20000 })
  })
  it('a failure while inserting the new lines leaves the previous calculation exactly as it was', async () => {
    const before = await counts()
    const bad = { line_id: line2, pharmacy_id: '00000000-0000-0000-0000-000000000000', gross: 1, returns: 0, collected: 1, eligible: 1 }
    await asUser(c, U.salesops, () => denied(c, async () => save(settlement, header(99999), [L(line1, ph1, 200000), bad], [{ advance_id: advance, amount: 5000 }]), /foreign key|violates/))
    expect(await counts()).toEqual(before)
  })
  it('a failure on the advance applications also rolls back the lines and the header', async () => {
    const before = await counts()
    await asUser(c, U.salesops, () => denied(c, async () => save(settlement, header(77777), [L(line1, ph1, 200000), L(line2, ph2, 300000)], [{ advance_id: advance, amount: 0 }]), /check|violates/))
    expect(await counts()).toEqual(before)
  })
  it('a settlement that is no longer a draft is refused and left untouched', async () => {
    await q(`update settlements set status='pending_verification' where id=$1`, [settlement])
    const before = await counts()
    await asUser(c, U.salesops, () => denied(c, async () => save(settlement, header(11111), [L(line1, ph1, 1)]), /Only a draft/))
    expect(await counts()).toEqual(before)
    await q(`update settlements set status='draft' where id=$1`, [settlement])
  })
  it('an unknown settlement is refused', async () => {
    await asUser(c, U.salesops, () => denied(c, async () => save('00000000-0000-0000-0000-000000000000', header(1), []), /not found/))
  })
})
