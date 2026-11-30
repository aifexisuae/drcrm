import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { Client } from 'pg'
import { randomUUID } from 'node:crypto'
import { resetDatabase, connect, asUser, asUserCommit, denied, newUser } from './helpers'

vi.mock('server-only', () => ({}))
import { beginAttempt, stageAndPublish, failAttempt, reapStale, type AttemptDb, type Staged } from '../../lib/statements/attempt'

// The real database functions and the real orchestration code, with a stand-in for the Supabase client that talks straight to Postgres
// (and can be told to fail at a chosen write stage).
let c: Client
const U: Record<string, string> = {}
let org = '', org2 = '', dist = '', pharm = ''

type Fault = { table?: string; rpc?: string; nth?: number }
function dbOf(client: Client, fault: Fault = {}): AttemptDb & { calls: Record<string, number> } {
  const calls: Record<string, number> = {}
  const hit = (key: string, kind: 'table' | 'rpc') => {
    calls[key] = (calls[key] ?? 0) + 1
    if (fault[kind] === key && (fault.nth ?? 1) === calls[key]) throw new Error(`injected failure at ${key}`)
  }
  return {
    calls,
    async rpc(fn, args) {
      try {
        hit(fn, 'rpc')
        const keys = Object.keys(args)
        const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`
        const r = await client.query(sql, keys.map(k => (args[k] !== null && typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k])))
        return { data: r.rows[0].r, error: null }
      } catch (e) { return { data: null, error: { message: (e as Error).message } } }
    },
    from: table => ({
      async insert(rows) {
        try {
          hit(table, 'table')
          const cols = Object.keys(rows[0])
          const q = `insert into public.${table} (${cols.map(x => `"${x}"`).join(',')}) select ${cols.map(x => `"${x}"`).join(',')} from jsonb_populate_recordset(null::public.${table}, $1::jsonb)`
          await client.query(q, [JSON.stringify(rows)])
          return { error: null }
        } catch (e) { return { error: { message: (e as Error).message } } }
      },
    }),
  }
}

async function newFile(o: { orgId?: string; sha?: string } = {}) {
  const id = randomUUID()
  await c.query(`insert into statement_files (id,org_id,distributor_id,filename,storage_path,sha256,period_start,period_end) values ($1,$2,$3,'s.csv','p',$4,'2026-07-01','2026-07-31')`,
    [id, o.orgId ?? org, o.orgId && o.orgId !== org ? (await c.query(`select id from distributors where org_id=$1`, [o.orgId])).rows[0].id : dist, o.sha ?? randomUUID()])
  return id
}

function staged(fileId: string, n: number, opts: { keyPrefix?: string; exceptions?: number; aliases?: Staged['aliases']; status?: Staged['status'] } = {}): Staged {
  const kp = opts.keyPrefix ?? randomUUID()
  const lines = Array.from({ length: n }, (_, i) => ({
    id: randomUUID(), org_id: org, file_id: fileId, distributor_id: dist, line_no: i + 1, doc_type: 'invoice', invoice_ref: `I${i}`, txn_date: '2026-07-05',
    pharmacy_name_raw: 'Al Noor', value: 100 + i, currency: 'INR', match_status: i < (opts.exceptions ?? 0) ? 'exception' : 'matched', pharmacy_id: pharm, dedupe_key: `${kp}|${i}`,
  }))
  const exceptions = lines.slice(0, opts.exceptions ?? 0).map(l => ({ id: randomUUID(), org_id: org, line_id: l.id, kind: 'low_confidence', detail: 'check' }))
  return { lines, exceptions, aliases: opts.aliases ?? [], status: opts.status ?? 'extracted', note: '', counts: { lines: n } }
}

const count = async (sql: string, p: unknown[] = []) => Number((await c.query(sql, p)).rows[0].n)
const fileLines = (f: string) => count('select count(*) n from statement_lines where file_id=$1', [f])
const fileExc = (f: string) => count('select count(*) n from match_exceptions e join statement_lines l on l.id=e.line_id where l.file_id=$1', [f])
const stageRows = (a: string) => count('select (select count(*) from statement_lines_stage where attempt_id=$1)+(select count(*) from match_exceptions_stage where attempt_id=$1) n', [a])
const fileState = async (f: string) => (await c.query('select status,row_count,error,last_attempt_id from statement_files where id=$1', [f])).rows[0]

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'admin', 'viewer', 'other']) U[n] = await newUser(c, `${n}@at.dev`)
  await c.query('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id
    org2 = (await c.query(`select platform_create_organization('Other','other','IN','INR') id`)).rows[0].id
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org, U.admin])
    await c.query(`select platform_add_member($1,$2,'Viewer')`, [org, U.viewer])
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org2, U.other])
  })
  for (const u of ['admin', 'viewer', 'other']) await asUserCommit(c, U[u], async () => { await c.query('select activate_my_memberships()') })
  dist = (await c.query(`insert into distributors (org_id,name) values ($1,'Gulf Med') returning id`, [org])).rows[0].id
  await c.query(`insert into distributors (org_id,name) values ($1,'Other Dist')`, [org2])
  pharm = (await c.query(`insert into pharmacies (org_id,code,registered_name,country) values ($1,'PH1','Al Noor','IN') returning id`, [org])).rows[0].id
})
afterAll(async () => { await c.end() })

describe('one consistent result', () => {
  it('publishes lines, review items, alias and final status together, and clears the holding rows', async () => {
    const f = await newFile()
    const prod = (await c.query(`insert into products (org_id,code,name,aliases) values ($1,'P1','Paracet 500',array['old']) returning id`, [org])).rows[0].id
    const db = dbOf(c)
    const b = await beginAttempt(db, { orgId: org, fileId: f, source: 'manual', userId: U.admin, label: null, params: { order: 'dmy' } })
    expect(b.state).toBe('started')
    if (b.state !== 'started') return
    expect(b.kind).toBe('new')
    expect((await fileState(f)).status).toBe('processing')
    expect(await fileLines(f)).toBe(0)  // nothing visible while processing
    const r = await stageAndPublish(db, b.id, staged(f, 5, { exceptions: 2, aliases: [{ product_id: prod, add: ['paracet 500mg', 'old'] }], status: 'needs_review' }))
    expect(r).toMatchObject({ state: 'published', rows: 5, exceptions: 2 })
    expect(await fileLines(f)).toBe(5)
    expect(await fileExc(f)).toBe(2)
    expect(await stageRows(b.id)).toBe(0)
    const s = await fileState(f)
    expect(s).toMatchObject({ status: 'needs_review', row_count: 5, last_attempt_id: b.id })
    expect((await c.query('select aliases from products where id=$1', [prod])).rows[0].aliases).toEqual(['old', 'paracet 500mg'])  // added once, no duplicate
    const a = (await c.query('select status,rows_published,exceptions_published,source,kind,triggered_by from statement_attempts where id=$1', [b.id])).rows[0]
    expect(a).toMatchObject({ status: 'succeeded', rows_published: 5, exceptions_published: 2, source: 'manual', kind: 'new', triggered_by: U.admin })
  })

  it('publishing twice does not duplicate anything', async () => {
    const f = await newFile()
    const db = dbOf(c)
    const b = await beginAttempt(db, { orgId: org, fileId: f, source: 'agent', userId: null, label: 'Mailbox', params: {} })
    if (b.state !== 'started') throw new Error('not started')
    const s = staged(f, 3, { exceptions: 1 })
    await stageAndPublish(db, b.id, s)
    const again = await stageAndPublish(db, b.id, s)
    expect(again.state).toBe('already_published')
    expect(await fileLines(f)).toBe(3)
    expect(await fileExc(f)).toBe(1)
  })

  it('staging and holding tables carry exactly the columns of the real tables (add new columns to both)', async () => {
    const cols = async (t: string) => (await c.query(`select column_name from information_schema.columns where table_schema='public' and table_name=$1 order by column_name`, [t])).rows.map(r => r.column_name as string)
    expect((await cols('statement_lines_stage')).filter(x => x !== 'attempt_id')).toEqual(await cols('statement_lines'))
    expect((await cols('match_exceptions_stage')).filter(x => x !== 'attempt_id')).toEqual(await cols('match_exceptions'))
  })
})

describe('a failure at any write stage leaves no partial result', () => {
  const stages: { name: string; fault: Fault }[] = [
    { name: 'while saving sales rows', fault: { table: 'statement_lines_stage', nth: 2 } },
    { name: 'while saving review items', fault: { table: 'match_exceptions_stage' } },
    { name: 'in the final publish step', fault: { rpc: 'publish_statement_attempt' } },
  ]
  for (const st of stages) {
    it(`fails cleanly ${st.name}, and a retry then publishes one complete result (alias applied once)`, async () => {
      const f = await newFile()
      const prod = (await c.query(`insert into products (org_id,code,name) values ($1,$2,'Brufen') returning id`, [org, 'B' + randomUUID().slice(0, 6)])).rows[0].id
      const s = staged(f, 7, { exceptions: 3, aliases: [{ product_id: prod, add: ['brufen 400'] }] })
      const bad = dbOf(c, st.fault)
      const b = await beginAttempt(bad, { orgId: org, fileId: f, source: 'manual', userId: U.admin, label: null, params: {} })
      if (b.state !== 'started') throw new Error('not started')
      await expect(stageAndPublish(bad, b.id, s, { size: 3, pool: 1 })).rejects.toThrow(/injected failure/)
      await failAttempt(dbOf(c), b.id, 'boom')
      expect(await fileLines(f)).toBe(0)
      expect(await fileExc(f)).toBe(0)
      expect(await stageRows(b.id)).toBe(0)
      expect((await c.query('select aliases from products where id=$1', [prod])).rows[0].aliases).toEqual([])  // no permanent change to master data
      expect(await fileState(f)).toMatchObject({ status: 'failed', row_count: null })
      expect((await c.query('select status,error from statement_attempts where id=$1', [b.id])).rows[0]).toMatchObject({ status: 'failed', error: 'boom' })

      const good = dbOf(c)
      const r = await beginAttempt(good, { orgId: org, fileId: f, source: 'manual', userId: U.admin, label: null, params: {} })
      expect(r).toMatchObject({ state: 'started', kind: 'retry' })
      if (r.state !== 'started') return
      await stageAndPublish(good, r.id, staged(f, 7, { exceptions: 3, aliases: [{ product_id: prod, add: ['brufen 400'] }] }))
      expect(await fileLines(f)).toBe(7)
      expect(await fileExc(f)).toBe(3)
      expect((await c.query('select aliases from products where id=$1', [prod])).rows[0].aliases).toEqual(['brufen 400'])
      expect((await fileState(f)).last_attempt_id).toBe(r.id)
    })
  }

  it('refuses to publish when the holding tables do not hold what the caller says it staged', async () => {
    const f = await newFile()
    const db = dbOf(c)
    const b = await beginAttempt(db, { orgId: org, fileId: f, source: 'manual', userId: null, label: null, params: {} })
    if (b.state !== 'started') throw new Error('not started')
    const s = staged(f, 4)
    await db.from('statement_lines_stage').insert(s.lines.slice(0, 3).map(l => ({ ...l, attempt_id: b.id })))  // one chunk went missing
    const r = await db.rpc('publish_statement_attempt', { p_attempt: b.id, p_status: 'extracted', p_lines: 4, p_exceptions: 0, p_note: '', p_counts: {}, p_aliases: [] })
    expect(r.error?.message).toMatch(/incomplete/)
    expect(await fileLines(f)).toBe(0)
    await failAttempt(db, b.id, 'incomplete')
    expect(await stageRows(b.id)).toBe(0)
  })

  it('a clash with rows another statement published meanwhile fails the whole publish and leaves the other result intact', async () => {
    const other = await newFile()
    const first = dbOf(c)
    const ob = await beginAttempt(first, { orgId: org, fileId: other, source: 'agent', userId: null, label: null, params: {} })
    if (ob.state !== 'started') throw new Error('x')
    await stageAndPublish(first, ob.id, staged(other, 3, { keyPrefix: 'shared' }))

    const f = await newFile()
    const db = dbOf(c)
    const b = await beginAttempt(db, { orgId: org, fileId: f, source: 'manual', userId: null, label: null, params: {} })
    if (b.state !== 'started') throw new Error('x')
    await expect(stageAndPublish(db, b.id, staged(f, 5, { keyPrefix: 'shared', exceptions: 2 }))).rejects.toThrow()  // overlapping dedupe keys
    await failAttempt(db, b.id, 'overlap')
    expect(await fileLines(f)).toBe(0)
    expect(await fileExc(f)).toBe(0)
    expect(await fileLines(other)).toBe(3)  // the earlier result is untouched and counted once
    expect((await fileState(other)).status).toBe('extracted')
  })
})

describe('repeat and concurrent submissions', () => {
  it('two requests starting at the same moment: one starts, the other is told which attempt is running', async () => {
    const f = await newFile()
    const c2 = await connect()
    try {
      const [x, y] = await Promise.all([
        beginAttempt(dbOf(c), { orgId: org, fileId: f, source: 'manual', userId: U.admin, label: null, params: {} }),
        beginAttempt(dbOf(c2), { orgId: org, fileId: f, source: 'upload', userId: U.admin, label: null, params: {} }),
      ])
      const states = [x.state, y.state].sort()
      expect(states).toEqual(['already_running', 'started'])
      const winner = [x, y].find(r => r.state === 'started')!
      const loser = [x, y].find(r => r.state === 'already_running')!
      expect(loser.id).toBe(winner.id)  // both can identify the same attempt
      expect(await count(`select count(*) n from statement_attempts where file_id=$1`, [f])).toBe(1)
    } finally { await c2.end() }
  })

  it('two publish calls for the same attempt at the same moment give one committed result', async () => {
    const f = await newFile()
    const c2 = await connect()
    try {
      const db = dbOf(c)
      const b = await beginAttempt(db, { orgId: org, fileId: f, source: 'manual', userId: null, label: null, params: {} })
      if (b.state !== 'started') throw new Error('x')
      const s = staged(f, 6, { exceptions: 2 })
      await db.from('statement_lines_stage').insert(s.lines.map(l => ({ ...l, attempt_id: b.id })))
      await db.from('match_exceptions_stage').insert(s.exceptions.map(e => ({ ...e, attempt_id: b.id })))
      const args = { p_attempt: b.id, p_status: 'extracted', p_lines: 6, p_exceptions: 2, p_note: '', p_counts: {}, p_aliases: [] }
      const [x, y] = await Promise.all([dbOf(c).rpc('publish_statement_attempt', args), dbOf(c2).rpc('publish_statement_attempt', args)])
      expect([x.error, y.error]).toEqual([null, null])
      expect([(x.data as { state: string }).state, (y.data as { state: string }).state].sort()).toEqual(['already_published', 'published'])
      expect(await fileLines(f)).toBe(6)
      expect(await fileExc(f)).toBe(2)
    } finally { await c2.end() }
  })

  it('two runners staging into the same attempt can never publish a doubled result', async () => {
    const f = await newFile()
    const db = dbOf(c)
    const b = await beginAttempt(db, { orgId: org, fileId: f, source: 'manual', userId: null, label: null, params: {} })
    if (b.state !== 'started') throw new Error('x')
    const s = staged(f, 4)
    await db.from('statement_lines_stage').insert(s.lines.map(l => ({ ...l, attempt_id: b.id })))
    await db.from('statement_lines_stage').insert(s.lines.map(l => ({ ...l, id: randomUUID(), attempt_id: b.id })))
    const r = await db.rpc('publish_statement_attempt', { p_attempt: b.id, p_status: 'extracted', p_lines: 4, p_exceptions: 0, p_note: '', p_counts: {}, p_aliases: [] })
    expect(r.error?.message).toMatch(/incomplete/)
    expect(await fileLines(f)).toBe(0)
    await failAttempt(db, b.id, 'doubled')
  })

  it('a file that already has its result is not processed again, and the existing attempt is pointed to', async () => {
    const f = await newFile()
    const db = dbOf(c)
    const b = await beginAttempt(db, { orgId: org, fileId: f, source: 'manual', userId: null, label: null, params: {} })
    if (b.state !== 'started') throw new Error('x')
    await stageAndPublish(db, b.id, staged(f, 2))
    expect(await beginAttempt(db, { orgId: org, fileId: f, source: 'agent', userId: null, label: null, params: {} })).toEqual({ state: 'already_done', id: b.id })
    expect(await fileLines(f)).toBe(2)
  })
})

describe('interrupted processing', () => {
  it('an attempt that goes quiet is closed, shows as failed with a reason, and the file can be retried', async () => {
    const f = await newFile()
    const db = dbOf(c)
    const b = await beginAttempt(db, { orgId: org, fileId: f, source: 'agent', userId: null, label: 'Mailbox', params: {} })
    if (b.state !== 'started') throw new Error('x')
    await db.from('statement_lines_stage').insert(staged(f, 3).lines.map(l => ({ ...l, attempt_id: b.id })))  // died with rows only half-staged
    expect(await beginAttempt(db, { orgId: org, fileId: f, source: 'manual', userId: null, label: null, params: {} })).toMatchObject({ state: 'already_running', id: b.id })  // still fresh
    await c.query(`update statement_attempts set heartbeat_at = now() - interval '30 minutes' where id=$1`, [b.id])
    expect(await reapStale(db, org)).toBeGreaterThanOrEqual(1)
    const a = (await c.query('select status,error from statement_attempts where id=$1', [b.id])).rows[0]
    expect(a.status).toBe('abandoned')
    expect(a.error).toMatch(/interrupted/i)
    expect(await stageRows(b.id)).toBe(0)
    expect(await fileState(f)).toMatchObject({ status: 'failed' })
    expect(await fileLines(f)).toBe(0)
    const r = await beginAttempt(db, { orgId: org, fileId: f, source: 'manual', userId: null, label: null, params: {} })
    expect(r).toMatchObject({ state: 'started', kind: 'retry' })
  })

  it('starting a new attempt also closes a stale one on its own', async () => {
    const f = await newFile()
    const db = dbOf(c)
    const b = await beginAttempt(db, { orgId: org, fileId: f, source: 'agent', userId: null, label: null, params: {} })
    if (b.state !== 'started') throw new Error('x')
    await c.query(`update statement_attempts set heartbeat_at = now() - interval '30 minutes' where id=$1`, [b.id])
    const n = await beginAttempt(db, { orgId: org, fileId: f, source: 'manual', userId: null, label: null, params: {} })
    expect(n.state).toBe('started')
    expect((await c.query('select status from statement_attempts where id=$1', [b.id])).rows[0].status).toBe('abandoned')
  })

  it('a stale or failed attempt never disturbs a result that already exists', async () => {
    const f = await newFile()
    const db = dbOf(c)
    const b = await beginAttempt(db, { orgId: org, fileId: f, source: 'manual', userId: null, label: null, params: {} })
    if (b.state !== 'started') throw new Error('x')
    await stageAndPublish(db, b.id, staged(f, 4, { exceptions: 1 }))
    await db.rpc('fail_statement_attempt', { p_attempt: b.id, p_reason: 'late failure', p_state: 'failed' })  // too late: already succeeded
    expect(await fileLines(f)).toBe(4)
    expect(await fileState(f)).toMatchObject({ status: 'extracted', row_count: 4 })
    expect((await c.query('select status from statement_attempts where id=$1', [b.id])).rows[0].status).toBe('succeeded')
  })
})

describe('access', () => {
  it('people with statement access can read the attempt history of their organisation only; nobody can call the write functions or read holding rows', async () => {
    const f = await newFile()
    const b = await beginAttempt(dbOf(c), { orgId: org, fileId: f, source: 'manual', userId: U.admin, label: null, params: {} })
    if (b.state !== 'started') throw new Error('x')
    await asUser(c, U.viewer, async () => { expect((await c.query('select id from statement_attempts where file_id=$1', [f])).rowCount).toBe(1) })
    await asUser(c, U.other, async () => { expect((await c.query('select id from statement_attempts where file_id=$1', [f])).rowCount).toBe(0) })
    await asUser(c, U.admin, async () => {
      await denied(c, () => c.query(`select public.begin_statement_attempt($1,$2,'manual',null,null,'{}')`, [org, f]))
      await denied(c, () => c.query(`select public.reap_stale_statement_attempts()`))
      await denied(c, () => c.query(`select * from statement_lines_stage`))
      await denied(c, () => c.query(`insert into statement_attempts (org_id,file_id,source) values ($1,$2,'manual')`, [org, f]))
    })
    await failAttempt(dbOf(c), b.id, 'cleanup')
  })
})
