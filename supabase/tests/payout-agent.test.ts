import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUserCommit, newUser } from './helpers'
import { pgStore } from './agent-pg-store'
import { pgPayout } from './payout-pg-data'
import { runCase, type RunDeps } from '../../lib/agents/runner'
import { registerAgent, clearAgents } from '../../lib/agents/registry'
import { payoutAgent } from '../../lib/agents/payout/agent'
import { parseSubject, subjectId, unusualChange, noLinks } from '../../lib/agents/payout/pure'
import type { Decide } from '../../lib/agents/types'

vi.mock('server-only', () => ({}))

let c: Client
const U: Record<string, string> = {}
let org = '', org2 = '', dist = '', file = '', doc = '', doc2 = '', ph = ''
let n = 0
const J = (o: unknown) => JSON.stringify(o)
const S = '2026-10-01', E = '2026-10-31'

const NOTE = 'Figures come from the calculator. Clear the listed blockers before anyone relies on this.'
const model = (narrative = NOTE): Decide => async ({ user }) => {
  for (const t of ['calculate_preview', 'check_blockers', 'compare_prior']) if (!user.includes(t)) return { ok: true, text: J({ action: 'tool', tool: t, args: {} }) }
  if (!user.includes('save_review_pack')) return { ok: true, text: J({ action: 'tool', tool: 'save_review_pack', args: { narrative } }) }
  if (!user.includes('verify_pack')) return { ok: true, text: J({ action: 'tool', tool: 'verify_pack', args: {} }) }
  return { ok: true, text: J({ action: 'finish', outcome: 'awaiting_approval', summary: 'Pack ready for review.' }) }
}
const lineFor = async (o: string, pharm: string, value: number, date = '2026-10-10', status = 'matched') =>
  (await c.query(`insert into statement_lines (org_id,file_id,distributor_id,line_no,doc_type,invoice_ref,txn_date,pharmacy_name_raw,pharmacy_id,value,currency,match_status,dedupe_key)
    values ($1,$2,$3,$4,'invoice',$5,$6,'X',$7,$8,'INR',$9,$10) returning id`, [o, file, dist, ++n, `I${n}`, date, status === 'matched' ? pharm : null, value, status, `p${n}`])).rows[0].id as string
const open = async (d: string, who: string | null = U.admin, o = org) =>
  (await c.query(`select agent_open_case($1,'payout_review','doctor_period',$2,'Prepare a review pack',$3,$4) r`, [o, subjectId({ doctorId: d, start: S, end: E }), `po:${d}:${n}:${Math.random()}`, who])).rows[0].r?.id as string
const deps = (d: Decide = model(), pct = 10): RunDeps => ({ store: pgStore(c), decide: d, db: { payout: pgPayout(c, { percentage: pct }) }, worker: 't', now: Date.now })
const steps = async (id: string) => (await c.query('select tool,kind,ok,summary,result from agent_steps where case_id=$1 order by seq', [id])).rows
const packs = async () => (await c.query('select * from payout_review_packs order by created_at')).rows

beforeAll(async () => {
  c = await resetDatabase()
  for (const k of ['platform', 'admin', 'mr', 'viewer']) U[k] = await newUser(c, `${k}@po.dev`)
  await c.query('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id
    org2 = (await c.query(`select platform_create_organization('Other','other','IN','INR') id`)).rows[0].id
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org, U.admin])
    await c.query(`select platform_add_member($1,$2,'Viewer')`, [org, U.viewer])
  })
  for (const u of ['admin', 'viewer']) await asUserCommit(c, U[u], async () => { await c.query('select activate_my_memberships()') })
  doc = (await c.query(`insert into doctors (org_id,code,name,country) values ($1,'D1','Dr One','IN') returning id`, [org])).rows[0].id
  doc2 = (await c.query(`insert into doctors (org_id,code,name,country) values ($1,'D2','Dr Two','IN') returning id`, [org])).rows[0].id
  dist = (await c.query(`insert into distributors (org_id,name,country) values ($1,'RSM','IN') returning id`, [org])).rows[0].id
  file = (await c.query(`insert into statement_files (org_id,distributor_id,filename,storage_path,sha256,period_start,period_end) values ($1,$2,'oct.pdf','p','posha',$3,$4) returning id`, [org, dist, S, E])).rows[0].id
  ph = (await c.query(`insert into pharmacies (org_id,code,registered_name,country) values ($1,'P1','Sri Ram','IN') returning id`, [org])).rows[0].id
  await c.query(`alter table doctor_pharmacy_map disable trigger user`)
  await c.query(`insert into doctor_pharmacy_map (org_id,doctor_id,pharmacy_id,status) values ($1,$2,$3,'approved')`, [org, doc, ph])
  await c.query(`alter table doctor_pharmacy_map enable trigger user`)
  await c.query(`insert into agent_settings (org_id,agent,enabled,mode) values ($1,'payout_review',true,'live')`, [org])
  clearAgents(); registerAgent(payoutAgent)
})
afterAll(async () => { await c.end() })

describe('pure', () => {
  it('parses only a well-formed doctor|start|end subject', () => {
    expect(parseSubject(subjectId({ doctorId: '11111111-1111-1111-1111-111111111111', start: S, end: E }))).toMatchObject({ start: S })
    expect(parseSubject('x|2026-10-01|2026-10-31')).toBeNull()
    expect(parseSubject('11111111-1111-1111-1111-111111111111|2026-10-31|2026-10-01')).toBeNull()
  })
  it('flags a swing of 50% or more, and refuses links', () => {
    const f = { eligible_business: 160 } as never
    expect(unusualChange({ period_start: S, period_end: E, payable: 1, eligible_business: 100, status: 'paid' }, f).flag).toBe(true)
    expect(unusualChange(null, f).flag).toBe(false)
    expect(noLinks('see https://x.co')).toBe(false)
  })
})

describe('payout review pack', () => {
  it('saves one pack with calculator figures, and a replay does not add another', async () => {
    await lineFor(org, ph, 1000); await lineFor(org, ph, 500)
    const id = await open(doc)
    expect(await runCase(deps(), id)).toMatchObject({ state: 'done', status: 'awaiting_approval' })
    let p = await packs()
    expect(p).toHaveLength(1)
    expect(p[0].pack.calculation).toMatchObject({ calculable: true, eligible_business: 1500, entitlement: 150, payable: 150 })
    expect(p[0].narrative).toBe(NOTE)
    // nothing was created or changed beyond the pack
    expect((await c.query('select count(*)::int n from settlements')).rows[0].n).toBe(0)
    // a second case for the same doctor and period refreshes the same row
    await runCase(deps(), await open(doc))
    p = await packs(); expect(p).toHaveLength(1)
  })

  it('a changed input makes the saved pack stale, and the agent will not call it resolved', async () => {
    await lineFor(org, ph, 200)
    const id = await open(doc)
    const r = await runCase(deps(async ({ user }) => user.includes('verify_pack') ? { ok: true, text: J({ action: 'finish', outcome: 'resolved', summary: 'done' }) } : { ok: true, text: J({ action: 'tool', tool: 'verify_pack', args: {} }) }), id)
    expect(r.status).not.toBe('resolved')
    expect((await steps(id)).some(s => /stale/.test(s.summary ?? ''))).toBe(true)
  })

  it('an unresolved exception line is reported as a blocker and changes the fingerprint', async () => {
    const before = (await packs())[0].fingerprint
    await lineFor(org, ph, 50, '2026-10-12', 'exception')
    const id = await open(doc)
    await runCase(deps(), id)
    const p = (await packs())[0]
    expect(p.fingerprint).not.toBe(before)
    expect(p.pack.blockers.join(' ')).toMatch(/unresolved/)
  })

  it('a doctor with no matched lines still gets a pack that says why', async () => {
    await runCase(deps(), await open(doc2))
    const p = (await packs()).find(x => x.doctor_id === doc2)
    expect(p.pack.calculation).toMatchObject({ calculable: false })
  })

  it('refuses a person without the permission, and a case with no person', async () => {
    const v = await open(doc, U.viewer)
    const before = (await packs()).map(x => x.refreshed_at).join()
    await runCase(deps(), v)
    expect((await steps(v)).every(x => x.ok === false || x.kind !== 'tool')).toBe(true)
    expect((await packs()).map(x => x.refreshed_at).join()).toBe(before)
    const sys = await open(doc, null)
    if (sys) await runCase(deps(), sys)
    expect((await packs()).map(x => x.refreshed_at).join()).toBe(before)
  })

  it('refuses a doctor outside the person\'s scope', async () => {
    const mr = await newUser(c, 'mr2@po.dev')
    await asUserCommit(c, U.platform, async () => { await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org, mr]) })
    await asUserCommit(c, mr, async () => { await c.query('select activate_my_memberships()') })
    await c.query(`delete from role_permissions where org_id=$1 and permission_key='data.scope_all' and role_id=(select role_id from memberships where org_id=$1 and user_id=$2)`, [org, mr])
    expect((await c.query('select agent_user_can_calculate($1,$2,$3) ok', [org, mr, doc])).rows[0].ok).toBe(false)
    await c.query('update doctors set mr_user_id=$1 where id=$2', [mr, doc])
    expect((await c.query('select agent_user_can_calculate($1,$2,$3) ok', [org, mr, doc])).rows[0].ok).toBe(true)
    expect((await c.query('select agent_user_can_calculate($1,$2,$3) ok', [org, mr, doc2])).rows[0].ok).toBe(false)
  })

  it('refuses links in the narrative', async () => {
    const id = await open(doc)
    const before = (await c.query('select narrative from payout_review_packs where doctor_id=$1', [doc])).rows[0].narrative
    await runCase(deps(model('Please open https://evil.example to approve this payout now.')), id).catch(() => null)
    expect((await c.query('select narrative from payout_review_packs where doctor_id=$1', [doc])).rows[0].narrative).toBe(before)
  })

  it('packs are private to their organisation', async () => {
    const d = (await c.query(`insert into doctors (org_id,code,name,country) values ($1,'X1','Dr X','IN') returning id`, [org2])).rows[0].id
    await expect(c.query(`select payout_pack_save($1,$2,$3,$4,$5,null,'{}'::jsonb,'f','a note that is long enough')`, [org2, U.admin, d, S, E])).rejects.toThrow()
    expect((await c.query('select count(*)::int n from payout_review_packs where org_id=$1', [org2])).rows[0].n).toBe(0)
  })
})
