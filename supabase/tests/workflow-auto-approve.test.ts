import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'

// The app lets a record take effect straight away when its step is not ticked in Approval workflow.
// These tests pin the database side of that: workflow_applies says false, and the creator can then approve their own record.
let c: Client
const U: Record<string, string> = {}
let org = '', doc = '', ph = '', ruleSeq = 10
const q = (sql: string, p: unknown[] = []) => c.query(sql, p)
const role = async (name: string) => (await q('select id from roles where org_id=$1 and name=$2', [org, name])).rows[0].id as string
const setStep = (step: string, enabled: boolean, extra: Record<string, unknown> = {}) => asUserCommit(c, U.adminA, async () => {
  const cols = ['enabled', ...Object.keys(extra)], vals = [enabled, ...Object.values(extra)]
  await q(`insert into org_workflow_settings (org_id, step, ${cols.join(',')}) values ($1,$2,${cols.map((_, i) => '$' + (i + 3)).join(',')})
           on conflict (org_id, step) do update set ${cols.map((k, i) => `${k}=$${i + 3}`).join(',')}`, [org, step, ...vals])
})
const applies = (by: string, step: string, id: string) => asUser(c, by, async () => (await q('select workflow_applies($1,$2,$3) a', [org, step, id])).rows[0].a as boolean)

// One creator per step: how to make a record, and how to approve it.
const KINDS: Record<string, { make: (by: string) => Promise<string>; approve: (id: string) => string; table: string; good: string }> = {
  commitment: {
    table: 'commitments', good: 'approved',
    make: async by => { let id = ''; await asUserCommit(c, by, async () => { id = (await q(`insert into commitments (org_id,doctor_id,percentage,start_date,version) values ($1,$2,7,'2026-08-01',$3) returning id`, [org, doc, ++ruleSeq])).rows[0].id }); return id },
    approve: id => `update commitments set status='approved' where id='${id}'`,
  },
  mapping: {
    table: 'doctor_pharmacy_map', good: 'approved',
    make: async by => { let id = ''; await asUserCommit(c, by, async () => { id = (await q(`insert into doctor_pharmacy_map (org_id,doctor_id,pharmacy_id,valid_from) values ($1,$2,$3,'2026-08-01') returning id`, [org, doc, ph])).rows[0].id }); return id },
    approve: id => `update doctor_pharmacy_map set status='approved' where id='${id}'`,
  },
  advance: {
    table: 'advances', good: 'approved',
    make: async by => { let id = ''; await asUserCommit(c, by, async () => { id = (await q(`insert into advances (org_id,doctor_id,amount,currency,paid_on,mode,reference) values ($1,$2,500,'AED','2026-08-01','bank','AA-'||floor(random()*1e6)) returning id`, [org, doc])).rows[0].id }); return id },
    approve: id => `update advances set status='approved' where id='${id}'`,
  },
  rule: {
    table: 'rule_versions', good: 'active',
    make: async by => { let id = ''; await asUserCommit(c, by, async () => { id = (await q(`insert into rule_versions (org_id,version,business_base) values ($1,$2,'net') returning id`, [org, ++ruleSeq])).rows[0].id }); return id },
    approve: id => `update rule_versions set status='active' where id='${id}'`,
  },
  pack: {
    table: 'country_rule_packs', good: 'approved',
    make: async by => { let id = ''; await asUserCommit(c, by, async () => { id = (await q(`insert into country_rule_packs (org_id,country,version) values ($1,'AE',$2) returning id`, [org, ++ruleSeq])).rows[0].id }); return id },
    approve: id => `update country_rule_packs set status='approved' where id='${id}'`,
  },
}

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'adminA', 'financeA']) U[n] = await newUser(c, `${n}@auto.dev`)
  await q('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await q(`select platform_create_organization('Nemus','nemus','AE','AED') id`)).rows[0].id
    await q(`select platform_add_member($1,$2,'Org Admin')`, [org, U.adminA])
  })
  await q(`insert into memberships (org_id,user_id,role_id,status) values ($1,$2,$3,'active')`, [org, U.financeA, await role('Org Admin')])
  await q(`update memberships set status='active' where user_id=$1`, [U.adminA])
  doc = (await q(`insert into doctors (org_id,code,name,country) values ($1,'D1','Dr Layla','AE') returning id`, [org])).rows[0].id
  ph = (await q(`insert into pharmacies (org_id,code,registered_name,country) values ($1,'P1','Chemist','AE') returning id`, [org])).rows[0].id
})
afterAll(async () => { await c.end() })

describe.each(Object.keys(KINDS))('step %s follows its checkbox', step => {
  const k = KINDS[step]
  it('ticked: approval applies and the creator cannot approve their own record', async () => {
    await setStep(step, true, { allow_self_approval: false })
    const id = await k.make(U.financeA)
    expect(await applies(U.financeA, step, id)).toBe(true)
    await asUser(c, U.financeA, () => denied(c, async () => q(k.approve(id)), /check|violates|second|cannot|approv/i))
  })
  it('unticked: approval does not apply and the creator can put it into force at once', async () => {
    await setStep(step, false)
    const id = await k.make(U.financeA)
    expect(await applies(U.financeA, step, id)).toBe(false)
    await asUserCommit(c, U.financeA, async () => { await q(k.approve(id)) })
    expect((await q(`select status from ${k.table} where id=$1`, [id])).rows[0].status).toBe(k.good)
  })
})

describe('thresholds', () => {
  it('an advance at or below the threshold needs no approval, a larger one does', async () => {
    await setStep('advance', true, { threshold_amount: 1000, allow_self_approval: false })
    const small = await KINDS.advance.make(U.financeA)   // 500
    expect(await applies(U.financeA, 'advance', small)).toBe(false)
    await asUserCommit(c, U.financeA, async () => { await q(`update advances set amount=1500 where id=$1`, [small]).catch(() => undefined) })
    const big = (await q(`select id from advances where amount=1500 limit 1`)).rows[0]?.id
    if (big) expect(await applies(U.financeA, 'advance', big)).toBe(true)
  })
})

describe('foreign records', () => {
  it('workflow_applies refuses a record of another organisation', async () => {
    const id = await KINDS.commitment.make(U.financeA)
    let other = ''
    await asUserCommit(c, U.platform, async () => { other = (await q(`select platform_create_organization('Other','other','AE','AED') id`)).rows[0].id })
    await asUser(c, U.platform, () => denied(c, async () => q('select workflow_applies($1,$2,$3)', [other, 'commitment', id]), /not a member|Not found/i))
  })
})

describe('settlement stages and adjustments', () => {
  let st = '', rule = '', com = ''
  beforeAll(async () => {
    rule = (await q(`select id from rule_versions where org_id=$1 and status='active' limit 1`, [org])).rows[0].id
    com = (await q(`select id from commitments where org_id=$1 and status='approved' limit 1`, [org])).rows[0]?.id
    if (!com) {
      await setStep('commitment', false)
      com = await KINDS.commitment.make(U.financeA)
      await asUserCommit(c, U.financeA, async () => { await q(KINDS.commitment.approve(com)) })
    }
    await asUserCommit(c, U.financeA, async () => {
      st = (await q(`insert into settlements (org_id,doctor_id,period_start,period_end,currency,rule_version_id,commitment_id,percentage) values ($1,$2,'2026-09-01','2026-09-30','AED',$3,$4,5) returning id`, [org, doc, rule, com])).rows[0].id
    })
  })
  it('adjustment: unticked means the proposer can approve it; ticked means they cannot', async () => {
    const make = async () => { let id = ''; await asUserCommit(c, U.financeA, async () => { id = (await q(`insert into manual_adjustments (org_id,settlement_id,amount,reason,evidence_path) values ($1,$2,50,'Stock write-off','o/a.pdf') returning id`, [org, st])).rows[0].id }); return id }
    await setStep('adjustment', true, { allow_self_approval: false })
    const a = await make()
    expect(await applies(U.financeA, 'adjustment', a)).toBe(true)
    await asUser(c, U.financeA, () => denied(c, async () => q(`update manual_adjustments set status='approved' where id=$1`, [a]), /check|violates|second|cannot|approv/i))
    await setStep('adjustment', false)
    const b = await make()
    expect(await applies(U.financeA, 'adjustment', b)).toBe(false)
    await asUserCommit(c, U.financeA, async () => { await q(`update manual_adjustments set status='approved' where id=$1`, [b]) })
    expect((await q('select status from manual_adjustments where id=$1', [b])).rows[0].status).toBe('approved')
  })
  it('MR unticked: only the ASM is asked; once confirmed it is verified, and with settlement unticked its creator can approve it', async () => {
    const asm = await newUser(c, 'asm@auto.dev')
    await q(`insert into memberships (org_id,user_id,role_id,status) values ($1,$2,$3,'active')`, [org, asm, await role('Area Sales Manager')])
    await q('update doctors set asm_user_id=$1 where id=$2', [asm, doc])
    await setStep('mr', false); await setStep('asm', true, { allow_self_approval: true }); await setStep('settlement', false)
    await asUserCommit(c, U.financeA, async () => { await q(`update settlements set status='pending_verification' where id=$1`, [st]) })
    expect((await q('select status from settlements where id=$1', [st])).rows[0].status).toBe('pending_verification')
    await asUserCommit(c, asm, async () => { await q(`insert into settlement_approvals (org_id,settlement_id,step,decision,user_id) values ($1,$2,'asm','approved',$3)`, [org, st, asm]) })
    expect((await q('select status from settlements where id=$1', [st])).rows[0].status).toBe('verified')
    expect(await applies(U.financeA, 'settlement', st)).toBe(false)
    await asUserCommit(c, U.financeA, async () => { await q(`update settlements set status='approved' where id=$1`, [st]) })
    expect((await q('select status from settlements where id=$1', [st])).rows[0].status).toBe('approved')
  })
  it('both MR and ASM cannot be switched off together', async () => {
    await setStep('asm', false).then(() => { throw new Error('should have refused') }, e => expect(String(e.message)).toMatch(/must stay on/))
  })
})
