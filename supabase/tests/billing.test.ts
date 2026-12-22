import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'
import { computeBill, monthStart, planFor, split, type Plan } from '@/lib/billing/calc'
import { billPdf } from '@/lib/billing/pdf'

const plan: Plan = {
  id: 'p', org_id: 'o', version: 1, plan_name: 'Standard', currency: 'INR', effective_from: '2026-01-01', tax_pct: 18, platform_fee: 15000,
  doctors_included: 100, doctor_rate: 60, statements_included: 20, statement_rate: 50, ai_markup_pct: 10, usd_rate: 80, setup_fee: 0, trial_months: 0, due_days: 15, prorate: true,
}
const usage = { doctors: 340, statements: 128, ai_usd: 0, created_at: '2026-01-10T00:00:00Z' }

describe('bill calculation', () => {
  it('matches the approved sample', () => {
    const b = computeBill(plan, usage, '2026-12-01', false)
    expect([b.subtotal, b.tax, b.total]).toEqual([34800, 6264, 41064])
  })
  it('charges nothing extra inside the included numbers', () => {
    expect(computeBill(plan, { ...usage, doctors: 5, statements: 0 }, '2026-12-01', false).subtotal).toBe(15000)
  })
  it('passes AI through with rate and mark-up, and says when there is no rate', () => {
    expect(computeBill(plan, { ...usage, ai_usd: 10 }, '2026-12-01', false).subtotal).toBe(34800 + 880)
    expect(computeBill({ ...plan, usd_rate: 0 }, { ...usage, ai_usd: 10 }, '2026-12-01', false).ai_unpriced).toBe(true)
  })
  it('prorates the platform fee only in the first month, adds setup once, and frees trial months', () => {
    const joined = { ...usage, doctors: 0, statements: 0, created_at: '2026-12-17T05:00:00Z' }
    expect(computeBill({ ...plan, setup_fee: 1000 }, joined, '2026-12-01', true).subtotal).toBeCloseTo(8258.06, 2)
    expect(computeBill({ ...plan, setup_fee: 1000, trial_months: 1 }, joined, '2026-12-01', true).subtotal).toBe(1000)
  })
  it('applies adjustments before tax', () => {
    const b = computeBill(plan, usage, '2026-12-01', false, [{ amount: -4800, reason: 'discount' }])
    expect([b.subtotal, b.total]).toEqual([30000, 35400])
  })
  it('picks the newest plan version already in force', () => {
    const v2 = { ...plan, id: 'q', version: 2, effective_from: '2027-01-01' }
    expect(planFor([plan, v2], 'o', '2026-12-01')?.id).toBe('p')
    expect(planFor([plan, v2], 'o', '2027-01-01')?.id).toBe('q')
    expect(planFor([plan], 'other', '2027-01-01')).toBeUndefined()
  })
  it('splits cost so the shares add back to the total', () => {
    expect(split(4590, [128, 60, 40]).reduce((a, b) => a + b, 0)).toBeCloseTo(4590, 8)
    expect(split(10, [0, 0, 0]).reduce((a, b) => a + b, 0)).toBeCloseTo(10, 8)
    expect(split(10, [])).toEqual([])
    expect(monthStart('2026-13', '2026-12-21')).toBe('2026-12-01')
  })
  it('makes a PDF even with rupee signs and unusual names', async () => {
    const c = computeBill(plan, usage, '2026-12-01', false, [{ amount: -1, reason: 'छूट ₹ discount' }])
    const bytes = await billPdf({ ...c, id: 'b', org_id: 'o', month: '2026-12-01', status: 'draft', plan_id: 'p', doctors: 1, statements: 1, ai_usd: 0, calculated_at: '', due_date: null, paid_ref: null }, 'Némus ₹ 製薬')
    expect(Buffer.from(bytes).subarray(0, 4).toString()).toBe('%PDF')
  })
})

describe('billing in the database', () => {
  let c: Client, admin: string, orgUser: string, org: string
  beforeAll(async () => {
    c = await resetDatabase()
    admin = await newUser(c, 'boss@platform.test'); orgUser = await newUser(c, 'orgadmin@client.test')
    await c.query('insert into public.platform_admins (user_id) values ($1)', [admin])
    org = await asUserCommit(c, admin, async () => (await c.query("select platform_create_organization('Client A','client-a','IN','INR','pilot') as id")).rows[0].id)
    await asUserCommit(c, admin, () => c.query("select platform_add_member($1,$2,'Org Admin')", [org, orgUser]))
    await c.query("update public.memberships set status='active' where user_id=$1", [orgUser])
    await c.query('update public.organizations set require_mfa=false where id=$1', [org])
    await c.query("insert into public.doctors (org_id, code, name, country) values ($1,'D1','One','IN'), ($1,'D2','Two','IN')", [org])
    await c.query("insert into public.doctors (org_id, code, name, country, active) values ($1,'D3','Gone','IN',false)", [org])
  }, 120000)
  afterAll(async () => { await c?.end() })

  const month = new Date().toISOString().slice(0, 7) + '-01'
  const savePlan = async () => (await c.query('select platform_save_plan($1,$2) as id', [org, JSON.stringify(plan)])).rows[0].id as string
  const bill = (planId: string, total: number) => JSON.stringify({ plan_id: planId, currency: 'INR', doctors: 2, statements: 0, ai_usd: 0, lines: [], adjustments: [], tax_pct: 18, subtotal: total, tax: 0, total })

  it('gives the platform admin counts only', async () => {
    await asUser(c, admin, async () => {
      const r = (await c.query('select * from platform_billing_usage($1)', [month])).rows.find(x => x.org_id === org)
      expect(r.doctors).toBe(2)
      expect(r.statements).toBe(0)
      expect(Object.keys(r)).not.toContain('code')
    })
  })

  it('refuses organisation users, anonymous callers and an admin without MFA', async () => {
    const calls = [
      () => c.query('select * from platform_billing_usage($1)', [month]), () => c.query('select * from platform_plans()'),
      () => c.query('select * from platform_bills_list()'), () => c.query('select platform_save_plan($1,$2)', [org, JSON.stringify(plan)]),
      () => c.query('select platform_save_bill($1,$2,$3)', [org, month, '{}']), () => c.query("select platform_set_bill_status(gen_random_uuid(),'paid')"),
      () => c.query('select * from platform_cost($1)', [month]), () => c.query("select platform_save_cost($1,'{}','{}')", [month]),
      () => c.query('select * from platform_price_plans'), () => c.query('select * from platform_bills'), () => c.query('select * from platform_costs'),
    ]
    for (const [uid, aal] of [[orgUser, 'aal2'], [admin, 'aal1'], [null, 'aal1']] as const)
      await asUser(c, uid, async () => { for (const call of calls) await denied(c, call, /permission denied|Platform admin/) }, aal)
  })

  it('versions plans, freezes a finalised bill and keeps billing out of the organisation audit log', async () => {
    const planId = await asUserCommit(c, admin, savePlan)
    await asUserCommit(c, admin, savePlan)
    expect((await c.query('select version from platform_price_plans where org_id=$1 order by version', [org])).rows.map(r => r.version)).toEqual([1, 2])
    const id = await asUserCommit(c, admin, async () => (await c.query('select platform_save_bill($1,$2,$3) as id', [org, month, bill(planId, 100)])).rows[0].id)
    await asUserCommit(c, admin, () => c.query('select platform_save_bill($1,$2,$3)', [org, month, bill(planId, 200)]))
    await asUser(c, admin, () => denied(c, () => c.query("select platform_set_bill_status($1,'paid')", [id]), /cannot be marked/))
    await asUserCommit(c, admin, () => c.query("select platform_set_bill_status($1,'finalised')", [id]))
    await asUser(c, admin, () => denied(c, () => c.query('select platform_save_bill($1,$2,$3)', [org, month, bill(planId, 999)]), /finalised/))
    await asUserCommit(c, admin, () => c.query("select platform_set_bill_status($1,'paid','UTR1')", [id]))
    const b = (await c.query('select status, total, paid_ref, due_date from platform_bills where id=$1', [id])).rows[0]
    expect([b.status, Number(b.total), b.paid_ref, b.due_date !== null]).toEqual(['paid', 200, 'UTR1', true])
    expect((await c.query("select count(*)::int as n from audit_log where org_id=$1 and (action like 'platform.plan%' or action like 'platform.bill%')", [org])).rows[0].n).toBe(0)
    expect((await c.query("select count(*)::int as n from audit_log where org_id is null and action like 'platform.bill%'")).rows[0].n).toBe(2)
  })

  it('carries costs forward until a month is saved', async () => {
    await asUserCommit(c, admin, () => c.query(`select platform_save_cost('2026-01-01','{"db_plan":25}','{"USD":85}')`))
    await asUser(c, admin, async () => expect((await c.query("select items from platform_cost('2026-05-01')")).rows[0].items.db_plan).toBe(25))
  })
})
