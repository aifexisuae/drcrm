import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'

let c: Client
const U: Record<string, string> = {}
let org = '', org2 = ''
const save = (u: string, o: string, agent = 'selftest', enabled = true, mode = 'preview', owner: string | null = null) =>
  asUserCommit(c, u, async () => (await c.query('select save_agent_settings($1,$2,$3,$4,6,20000,120,3,$5) id', [o, agent, enabled, mode, owner])).rows[0].id)
const open = async (o: string, key: string, agent = 'selftest') =>
  (await c.query(`select agent_open_case($1,$2,'exception','line-1','Resolve the sale',$3,null) r`, [o, agent, key])).rows[0].r as { id: string; created: boolean } | null

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'admin', 'viewer', 'other']) U[n] = await newUser(c, `${n}@ag.dev`)
  await c.query('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id
    org2 = (await c.query(`select platform_create_organization('Other','other','IN','INR') id`)).rows[0].id
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org, U.admin])
    await c.query(`select platform_add_member($1,$2,'Viewer')`, [org, U.viewer])
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org2, U.other])
  })
  for (const u of ['admin', 'viewer', 'other']) await asUserCommit(c, U[u], async () => { await c.query('select activate_my_memberships()') })
})
afterAll(async () => { await c.end() })

describe('agent runner tables', () => {
  it('agents are off by default: a case cannot be opened until an admin enables the agent', async () => {
    expect(await open(org, 'k0')).toBeNull()
    await save(U.admin, org, 'selftest', false)
    expect(await open(org, 'k0')).toBeNull()
    await save(U.admin, org, 'selftest', true)
    const r = await open(org, 'k0')
    expect(r?.created).toBe(true)
  })

  it('only people with agents.manage can change settings, and the owner must belong to the organisation', async () => {
    await denied(c, () => asUser(c, U.viewer, () => c.query('select save_agent_settings($1,$2,true,$3,6,20000,120,3,null)', [org, 'selftest', 'live'])), /permission/)
    await denied(c, () => asUser(c, U.other, () => c.query('select save_agent_settings($1,$2,true,$3,6,20000,120,3,null)', [org, 'selftest', 'live'])), /permission/)
    await denied(c, () => asUser(c, U.admin, () => c.query('select save_agent_settings($1,$2,true,$3,6,20000,120,3,$4)', [org, 'selftest', 'preview', U.other])), /owner must be an active member/)
    await denied(c, () => asUser(c, U.admin, () => c.query(`select save_agent_settings($1,'selftest',true,'wild',6,20000,120,3,null)`, [org])))
    await denied(c, () => asUser(c, U.admin, () => c.query(`select save_agent_settings($1,'Bad Name',true,'preview',6,20000,120,3,null)`, [org])))
  })

  it('a duplicate trigger returns the same case, not a second one', async () => {
    const a = await open(org, 'dup-1'), b = await open(org, 'dup-1')
    expect(a?.created).toBe(true); expect(b?.created).toBe(false); expect(b?.id).toBe(a?.id)
    expect((await c.query(`select count(*)::int n from agent_cases where idempotency_key='dup-1'`)).rows[0].n).toBe(1)
  })

  it('tenant isolation: another organisation sees nothing, and people without agents.view see nothing', async () => {
    await open(org, 'iso-1')
    expect((await asUser(c, U.other, () => c.query('select id from agent_cases'))).rows).toHaveLength(0)
    expect((await asUser(c, U.other, () => c.query('select id from agent_settings'))).rows.every(() => false)).toBe(true)
    expect((await asUser(c, U.viewer, () => c.query('select id from agent_cases'))).rows).toHaveLength(0)
    expect((await asUser(c, U.admin, () => c.query('select id from agent_cases'))).rows.length).toBeGreaterThan(0)
    await save(U.other, org2, 'selftest', true)
    const mine = await open(org2, 'iso-1')   // same key, different organisation: its own case
    expect(mine?.created).toBe(true)
  })

  it('people cannot write the tables directly or call the runner functions', async () => {
    await denied(c, () => asUser(c, U.admin, () => c.query(`insert into agent_cases (org_id,agent,subject_type,subject_id,goal,idempotency_key) values ($1,'selftest','x','1','g','hack')`, [org])))
    await denied(c, () => asUser(c, U.admin, () => c.query(`update agent_cases set status='resolved' where org_id=$1`, [org])))
    await denied(c, () => asUser(c, U.admin, () => c.query(`select agent_open_case($1,'selftest','x','1','g','k',null)`, [org])), /permission denied/)
    await denied(c, () => asUser(c, U.admin, () => c.query(`select agent_claim_action($1,gen_random_uuid(),'t','{}','k')`, [org])), /permission denied/)
    await denied(c, () => asUser(c, U.admin, () => c.query(`select * from agent_due_cases(5)`)), /permission denied/)
  })

  it('only one worker can hold a case; an interrupted run is picked up again after its lease; only the holder can release', async () => {
    const id = (await open(org, 'claim-1'))!.id
    expect((await c.query('select agent_claim_case($1,$2,150) ok', [id, 'w1'])).rows[0].ok).toBe(true)
    expect((await c.query('select agent_claim_case($1,$2,150) ok', [id, 'w2'])).rows[0].ok).toBe(false)
    expect((await c.query(`select agent_release_case($1,'w2','escalated','x',null,null,null,null,null,1,1,0) ok`, [id])).rows[0].ok).toBe(false)
    await c.query(`update agent_cases set claimed_until = now() - interval '1 minute' where id=$1`, [id])   // the host died mid-run
    expect((await c.query('select agent_claim_case($1,$2,150) ok', [id, 'w2'])).rows[0].ok).toBe(true)
    expect((await c.query(`select agent_release_case($1,'w2','awaiting_evidence','Need the PIN','Ask the reviewer','reviewer_reply',null,'{"n":1}'::jsonb,null,2,500,1) ok`, [id])).rows[0].ok).toBe(true)
    const r = (await c.query('select status, outcome, awaiting_event, steps_total, tokens_total, followups, claimed_by, state from agent_cases where id=$1', [id])).rows[0]
    expect(r).toMatchObject({ status: 'awaiting_evidence', awaiting_event: 'reviewer_reply', steps_total: 2, tokens_total: 500, followups: 1, claimed_by: null, state: { n: 1 } })
  })

  it('a resolved case cannot be claimed again', async () => {
    const id = (await open(org, 'res-1'))!.id
    await c.query('select agent_claim_case($1,$2,150)', [id, 'w1'])
    await c.query(`select agent_release_case($1,'w1','resolved','Done',null,null,null,null,null,1,1,0)`, [id])
    expect((await c.query('select agent_claim_case($1,$2,150) ok', [id, 'w2'])).rows[0].ok).toBe(false)
    expect((await c.query('select closed_at is not null c from agent_cases where id=$1', [id])).rows[0].c).toBe(true)
  })

  it('an action key is claimed once: a replay gets the first action back, and another case cannot use the key', async () => {
    const a = (await open(org, 'act-1'))!.id, b = (await open(org, 'act-2'))!.id
    const first = (await c.query(`select agent_claim_action($1,$2,'record_mapping','{"x":1}','key-1') r`, [org, a])).rows[0].r
    expect(first.fresh).toBe(true)
    await c.query(`update agent_actions set status='applied', result='{"ok":true}'::jsonb where id=$1`, [first.id])
    const again = (await c.query(`select agent_claim_action($1,$2,'record_mapping','{"x":1}','key-1') r`, [org, a])).rows[0].r
    expect(again).toMatchObject({ fresh: false, status: 'applied', id: first.id, result: { ok: true } })
    await denied(c, () => c.query(`select agent_claim_action($1,$2,'record_mapping','{}','key-1')`, [org, b]), /another case/)
    await denied(c, () => c.query(`select agent_claim_action($1,gen_random_uuid(),'t','{}','key-2')`, [org]), /Case not found/)
  })

  it('due cases: only enabled agents, only when due and not under a live lease', async () => {
    const id = (await open(org, 'due-1'))!.id
    expect((await c.query('select case_id from agent_due_cases(50)')).rows.map(r => r.case_id)).toContain(id)
    await c.query('select agent_claim_case($1,$2,150)', [id, 'w1'])
    expect((await c.query('select case_id from agent_due_cases(50)')).rows.map(r => r.case_id)).not.toContain(id)
    await c.query(`update agent_cases set claimed_until = now() - interval '1 second' where id=$1`, [id])
    expect((await c.query('select case_id from agent_due_cases(50)')).rows.map(r => r.case_id)).toContain(id)
    await save(U.admin, org, 'selftest', false)
    expect((await c.query('select case_id from agent_due_cases(50)')).rows.map(r => r.case_id)).not.toContain(id)
    await save(U.admin, org, 'selftest', true)
  })

  it('a reviewer reply is stored as evidence and puts the case back in the queue; others cannot reply', async () => {
    const id = (await open(org, 'reply-1'))!.id
    await c.query('select agent_claim_case($1,$2,150)', [id, 'w1'])
    await c.query(`select agent_release_case($1,'w1','awaiting_evidence','Need the PIN','Ask','reviewer_reply',null,null,null,1,1,1)`, [id])
    await denied(c, () => asUser(c, U.viewer, () => c.query('select agent_reply($1,$2,$3)', [org, id, 'PIN 560001'])), /permission/)
    await denied(c, () => asUser(c, U.other, () => c.query('select agent_reply($1,$2,$3)', [org, id, 'PIN 560001'])), /permission/)
    await asUserCommit(c, U.admin, async () => { await c.query('select agent_reply($1,$2,$3)', [org, id, 'PIN 560001']) })
    const r = (await c.query('select status, awaiting_event, next_event_at is not null due, evidence from agent_cases where id=$1', [id])).rows[0]
    expect(r.status).toBe('open'); expect(r.awaiting_event).toBeNull(); expect(r.due).toBe(true)
    expect(r.evidence[0]).toMatchObject({ type: 'reviewer_reply', text: 'PIN 560001' })
  })

  it('changes to settings and cases are in the audit log', async () => {
    const n = (await c.query(`select count(*)::int n from audit_log where org_id=$1 and entity in ('agent_settings','agent_cases')`, [org])).rows[0].n
    expect(n).toBeGreaterThan(0)
  })
})
