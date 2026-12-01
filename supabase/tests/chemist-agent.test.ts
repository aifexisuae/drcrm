import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'
import { pgStore } from './agent-pg-store'
import { pgChemist } from './chemist-pg-data'
import { runCase, type RunDeps } from '../../lib/agents/runner'
import { registerAgent, clearAgents } from '../../lib/agents/registry'
import { chemistAgent } from '../../lib/agents/chemist/agent'
import { extractPin, pinFromSource, rankCandidates, decisive, applicableMapping, mappingKey } from '../../lib/agents/chemist/pure'
import type { Decide } from '../../lib/agents/types'

vi.mock('server-only', () => ({}))

let c: Client
const U: Record<string, string> = {}
let org = '', org2 = '', dist = '', file = ''
const P: Record<string, string> = {}
let n = 0
const J = (o: unknown) => JSON.stringify(o)

/** A model that does what the instructions say, from what the tools returned (read out of the step summaries it is shown). */
const model: Decide = async ({ user }) => {
  if (!user.includes('inspect_line')) return { ok: true, text: J({ action: 'tool', tool: 'inspect_line', args: {} }) }
  if (!user.includes('lookup_mappings')) return { ok: true, text: J({ action: 'tool', tool: 'lookup_mappings', args: {} }) }
  const reuse = /An approved mapping exists \(mapping ([0-9a-f-]{36})\)/.exec(user)
  if (reuse && !user.includes('apply_approved_mapping')) return { ok: true, text: J({ action: 'tool', tool: 'apply_approved_mapping', args: { mapping_id: reuse[1] } }) }
  if (reuse) return { ok: true, text: J({ action: 'finish', outcome: 'resolved', summary: 'Reused the approved mapping.' }) }
  if (!user.includes('search_chemists')) return { ok: true, text: J({ action: 'tool', tool: 'search_chemists', args: {} }) }
  const one = /one stands out: .*?\(([A-Z0-9-]+)\)/.exec(user)
  if (one && !user.includes('propose_mapping')) {
    const id = Object.entries(P).find(([k]) => k.toUpperCase() === one[1])?.[1] ?? (user.match(/"decisive":\{"pharmacy_id":"([0-9a-f-]{36})"/)?.[1])
    return { ok: true, text: J({ action: 'tool', tool: 'propose_mapping', args: { pharmacy_id: id, reason: 'Only outlet with this name and the same PIN.' } }) }
  }
  if (one) return { ok: true, text: J({ action: 'finish', outcome: 'awaiting_approval', summary: 'Proposed one outlet for a reviewer.' }) }
  return { ok: true, text: J({ action: 'ask', question: 'Which PIN or locality does the source row carry?' }) }
}

const line = async (name: string, pinText: string | null, o = org, d = dist) => {
  const id = (await c.query(`insert into statement_lines (org_id,file_id,distributor_id,line_no,doc_type,invoice_ref,txn_date,pharmacy_name_raw,value,currency,match_status,dedupe_key)
     values ($1,$2,$3,$4,'invoice',$5,'2026-10-05',$6,100,'INR','exception',$7) returning id`, [o, file, d, ++n, `INV-${n}`, name, `k${n}`])).rows[0].id
  await c.query(`insert into match_exceptions (org_id,line_id,kind,detail) values ($1,$2,'conflict','same name, several outlets')`, [o, id])
  if (pinText) await c.query(`insert into statement_source_rows (org_id,file_id,attempt_id,row_no,outcome,line_id,detail) values ($1,$2,gen_random_uuid(),$3,'imported',$4,$5::jsonb)`, [o, file, n, id, J({ chemist: name, 'col:Address': pinText })])
  return id as string
}
const open = async (lineId: string, who: string | null = U.admin) =>
  (await c.query(`select agent_open_case($1,'chemist_exception','statement_line',$2,'Resolve the sale',$3,$4) r`, [org, lineId, `line:${lineId}`, who])).rows[0].r.id as string
const deps = (d: Decide = model): RunDeps => ({ store: pgStore(c), decide: d, db: { chemist: pgChemist(c) }, worker: 't', now: Date.now })
const steps = async (id: string) => (await c.query('select tool,kind,ok,summary,result from agent_steps where case_id=$1 order by seq', [id])).rows
const caseRow = async (id: string) => (await c.query('select status,outcome,state from agent_cases where id=$1', [id])).rows[0]
const mode = (m: 'preview' | 'live') => c.query(`insert into agent_settings (org_id,agent,enabled,mode) values ($1,'chemist_exception',true,$2) on conflict (org_id,agent) do update set enabled=true, mode=$2`, [org, m])

beforeAll(async () => {
  c = await resetDatabase()
  for (const k of ['platform', 'admin', 'viewer']) U[k] = await newUser(c, `${k}@ch.dev`)
  await c.query('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id
    org2 = (await c.query(`select platform_create_organization('Other','other','IN','INR') id`)).rows[0].id
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org, U.admin])
    await c.query(`select platform_add_member($1,$2,'Viewer')`, [org, U.viewer])
  })
  for (const u of ['admin', 'viewer']) await asUserCommit(c, U[u], async () => { await c.query('select activate_my_memberships()') })
  dist = (await c.query(`insert into distributors (org_id,name,country) values ($1,'RSM Pharma','IN') returning id`, [org])).rows[0].id
  file = (await c.query(`insert into statement_files (org_id,distributor_id,filename,storage_path,sha256,period_start,period_end) values ($1,$2,'oct.pdf','p','chsha','2026-10-01','2026-10-31') returning id`, [org, dist])).rows[0].id
  const ph = async (code: string, name: string, addr: string | null) => { P[code] = (await c.query(`insert into pharmacies (org_id,code,registered_name,address,country) values ($1,$2,$3,$4,'IN') returning id`, [org, code, name, addr])).rows[0].id }
  await ph('SR-N', 'Sri Ram Medicals', 'Jayanagar, Bengaluru 560011')
  await ph('SR-S', 'Sri Ram Medicals', 'Banashankari, Bengaluru 560041')
  await ph('ZEN', 'Zenith Chemist', 'MG Road, Pune 411001')
  await ph('ZEN2', 'Zenith Chemist and Drug House', null)
  clearAgents(); registerAgent(chemistAgent)
})
afterAll(async () => { await c.end() })

describe('pure comparison', () => {
  it('finds a PIN in printed text, ignores longer numbers', () => {
    expect(extractPin('Sri Ram, Jayanagar 560 011')).toBe('560011')
    expect(extractPin('inv 1234567890')).toBeNull()
    expect(extractPin('x', 'Shop 4, 560041')).toBe('560041')
    expect(pinFromSource('SRI RAM MEDICALS 104522', ['SRI RAM MEDICALS 104522', 'Jayanagar 560011'])).toBe('560011')
    expect(pinFromSource('SRI RAM MEDICALS 104522', ['SRI RAM MEDICALS 104522'])).toBeNull()
    expect(mappingKey('SRI RAM MEDICALS 104522')).toBe('sri ram medicals')
  })
  it('a different PIN rules an outlet out, an unknown PIN does not', () => {
    const master = [{ id: 'a', code: 'A', registered_name: 'Sri Ram Medicals', trading_name: null, tax_id: null, active: true, address: 'Jayanagar 560011' }, { id: 'b', code: 'B', registered_name: 'Sri Ram Medicals', trading_name: null, tax_id: null, active: true, address: 'Banashankari 560041' }]
    const base = { rawName: 'SRI RAM MEDICALS', master, linkedIds: new Set<string>(), codes: new Map(), rejectedIds: new Set<string>() }
    expect(decisive(rankCandidates({ ...base, pin: '560011' }), '560011')).toMatchObject({ ok: true, candidate: { id: 'a' } })
    expect(decisive(rankCandidates({ ...base, pin: null }), null)).toMatchObject({ ok: false })
    expect(decisive(rankCandidates({ ...base, pin: '560099' }), '560099')).toMatchObject({ ok: false })
    expect(decisive(rankCandidates({ ...base, pin: '560011', rejectedIds: new Set(['a']) }), '560011')).toMatchObject({ ok: false })
  })
  it('an approved mapping for another PIN is not reused', () => {
    const m = [{ id: 'm1', distributor_id: 'd', raw_norm: 'sri ram medicals', pin: '560041', pharmacy_id: 'b', status: 'approved' as const, evidence: {} }]
    expect(applicableMapping(m, 'SRI RAM MEDICALS 104522', '560041', 'd').approved?.id).toBe('m1')
    const r = applicableMapping(m, 'SRI RAM MEDICALS', '560011', 'd')
    expect(r.approved).toBeNull(); expect(r.conflict).toMatch(/560041/)
    expect(applicableMapping(m, 'SRI RAM MEDICALS', '560041', 'other-dist').approved).toBeNull()
  })
})

describe('acceptance: same trigger, different tool calls because the evidence differs', () => {
  it('same printed name, the source PIN separates the outlets: one is proposed, nothing is applied', async () => {
    await mode('live')
    const north = await line('SRI RAM MEDICALS 104522', 'Jayanagar, Bengaluru 560011')
    const south = await line('SRI RAM MEDICALS 104523', 'Banashankari, Bengaluru 560041')
    const a = await open(north), b = await open(south)
    const ra = await runCase(deps(), a)
    expect(ra).toMatchObject({ state: 'done', status: 'awaiting_approval' })
    expect(await runCase(deps(), b)).toMatchObject({ state: 'done', status: 'awaiting_approval' })
    const pa = (await steps(a)).find(s => s.tool === 'propose_mapping'), pb = (await steps(b)).find(s => s.tool === 'propose_mapping')
    expect(pa?.result.pharmacy_id).toBe(P['SR-N']); expect(pb?.result.pharmacy_id).toBe(P['SR-S'])
    // a proposal never changes the ledger
    expect((await c.query(`select count(*)::int n from statement_lines where id in ($1,$2) and pharmacy_id is not null`, [north, south])).rows[0].n).toBe(0)
    expect((await c.query(`select count(*)::int n from match_exceptions where line_id in ($1,$2) and status='open'`, [north, south])).rows[0].n).toBe(2)
  })

  it('same name and no PIN or address: the agent asks for the identifier and stays unresolved', async () => {
    const l = await line('SRI RAM MEDICALS', null)
    const id = await open(l)
    expect(await runCase(deps(), id)).toMatchObject({ state: 'done', status: 'awaiting_evidence' })
    expect((await steps(id)).map(s => s.tool ?? s.kind)).toEqual(['inspect_line', 'lookup_mappings', 'search_chemists', 'ask'])
    expect((await caseRow(id)).outcome).toMatch(/PIN or locality/)
    expect((await c.query('select match_status, pharmacy_id from statement_lines where id=$1', [l])).rows[0]).toMatchObject({ match_status: 'exception', pharmacy_id: null })
  })

  it('a later statement reuses the mapping a person approved, with an audit reference to it', async () => {
    const first = await line('SRI RAM MEDICALS 104599', 'Banashankari 560041')
    const mid = await c.query(`select chemist_mapping_decide($1,$2,'sri ram medicals','560041',$3,'approved','{"by":"reviewer"}'::jsonb,null,$4) id`, [org, dist, P['SR-S'], U.admin])
    const later = await line('SRI RAM MEDICALS 104700', 'Banashankari 560041')
    const id = await open(later, null)   // opened by the system: only an approved mapping may be applied
    expect(await runCase(deps(), id)).toMatchObject({ state: 'done', status: 'resolved' })
    const row = (await c.query('select pharmacy_id, match_method, match_status from statement_lines where id=$1', [later])).rows[0]
    expect(row).toMatchObject({ pharmacy_id: P['SR-S'], match_method: 'alias', match_status: 'matched' })
    expect((await c.query(`select resolution from match_exceptions where line_id=$1`, [later])).rows[0].resolution).toContain(mid.rows[0].id)
    expect((await c.query(`select status from agent_actions where case_id=$1 and tool='apply_approved_mapping'`, [id])).rows[0].status).toBe('applied')
    expect(first).toBeTruthy()
  })

  it('the same name with a different PIN does not reuse that mapping', async () => {
    const l = await line('SRI RAM MEDICALS 104800', 'Jayanagar 560011')
    const id = await open(l, null)
    await runCase(deps(), id)
    const used = (await steps(id)).map(s => s.tool)
    expect(used).not.toContain('apply_approved_mapping')
    expect((await c.query('select pharmacy_id from statement_lines where id=$1', [l])).rows[0].pharmacy_id).toBeNull()
  })

  it('an outlet a reviewer rejected for this name is never proposed again', async () => {
    const l = await line('ZENITH CHEMIST 70017', null)
    await c.query(`select chemist_mapping_decide($1,$2,'zenith chemist',null,$3,'rejected','{"why":"different shop"}'::jsonb,null,$4)`, [org, dist, P['ZEN'], U.admin])
    const id = await open(l)
    await runCase(deps(), id)
    const proposed = (await steps(id)).find(s => s.tool === 'propose_mapping')
    expect(proposed?.result?.pharmacy_id).not.toBe(P['ZEN'])
  })
})

describe('guards', () => {
  it('preview mode: a reuse is only proposed', async () => {
    await mode('preview')
    const l = await line('SRI RAM MEDICALS 104900', 'Banashankari 560041')
    const id = await open(l, null)
    await runCase(deps(), id)
    expect((await c.query('select pharmacy_id from statement_lines where id=$1', [l])).rows[0].pharmacy_id).toBeNull()
    await mode('live')
  })
  it('the apply step re-checks: a line resolved by a person meanwhile is left alone', async () => {
    const l = await line('SRI RAM MEDICALS 105000', 'Banashankari 560041')
    const id = await open(l, null)
    await c.query(`update statement_lines set pharmacy_id=$2, match_method='manual', match_status='matched' where id=$1`, [l, P['ZEN']])
    await runCase(deps(), id)
    expect((await c.query('select pharmacy_id from statement_lines where id=$1', [l])).rows[0].pharmacy_id).toBe(P['ZEN'])
  })
  it('mappings are tenant-scoped and only visible to people who can view exceptions; no direct writes', async () => {
    expect((await asUser(c, U.admin, () => c.query('select id from chemist_mappings'))).rows.length).toBeGreaterThan(0)
    await denied(c, () => asUser(c, U.admin, () => c.query(`insert into chemist_mappings (org_id,distributor_id,raw_norm,pharmacy_id,status) values ($1,$2,'x y',$3,'approved')`, [org, dist, P['ZEN']])))
    await denied(c, () => asUser(c, U.viewer, () => c.query(`select chemist_mapping_decide($1,$2,'abc',null,$3,'approved','{}'::jsonb,null,null)`, [org, dist, P['ZEN']])), /permission/)
    await denied(c, () => c.query(`select chemist_mapping_decide($1,$2,'abc',null,$3,'approved','{}'::jsonb,null,$4)`, [org, dist, P['ZEN'], U.viewer]), /permission/)
    expect((await c.query(`select count(*)::int n from audit_log where entity='chemist_mappings'`)).rows[0].n).toBeGreaterThan(0)
  })
})
