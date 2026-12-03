import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { Client } from 'pg'
import { randomUUID } from 'node:crypto'
import { resetDatabase, connect, asUserCommit, newUser } from './helpers'

vi.mock('server-only', () => ({}))
import { extractFile } from '../../lib/statements/pipeline'
import { autoMap } from '../../lib/statements/parse'

// extractFile itself (the code the statement screen and the import agent both call), run against the real database functions.
// The Supabase client is replaced by a small stand-in that runs simple selects and inserts as SQL, and can fail at a chosen write stage.
let c: Client
let org = '', dist = '', pharm = ''
const U: Record<string, string> = {}

type Fault = { table?: string; rpc?: string; nth?: number }
function fakeAdmin(client: Client, fault: Fault = {}) {
  const calls: Record<string, number> = {}
  const hit = (key: string, kind: 'table' | 'rpc') => { calls[key] = (calls[key] ?? 0) + 1; if (fault[kind] === key && (fault.nth ?? 1) === calls[key]) throw new Error(`injected failure at ${key}`) }
  const chain = (table: string) => {
    let cols = '*'; const where: string[] = []; const args: unknown[] = []
    const add = (sql: (n: number) => string, v: unknown) => { args.push(v); where.push(sql(args.length)) }
    const run = async () => {
      try {
        const r = await client.query(`select ${cols} from public.${table}${where.length ? ' where ' + where.join(' and ') : ''}`, args)
        return { data: r.rows, error: null, count: r.rowCount }
      } catch (e) { return { data: null, error: { message: (e as Error).message }, count: 0 } }
    }
    const q: Record<string, unknown> = {
      select: (cs?: string) => { if (cs && cs !== '*') cols = cs; return q },
      eq: (k: string, v: unknown) => { add(n => `"${k}" = $${n}`, v); return q },
      neq: (k: string, v: unknown) => { add(n => `"${k}" <> $${n}`, v); return q },
      in: (k: string, v: unknown[]) => { add(n => `"${k}" = any($${n})`, v); return q },
      gte: (k: string, v: unknown) => { add(n => `"${k}" >= $${n}`, v); return q },
      lte: (k: string, v: unknown) => { add(n => `"${k}" <= $${n}`, v); return q },
      not: (k: string, op: string, v: unknown) => { if (op === 'is' && v === null) where.push(`"${k}" is not null`); return q },
      order: () => q, range: () => q, limit: () => q,
      maybeSingle: async () => { const r = await run(); return { data: r.data?.[0] ?? null, error: r.error } },
      single: async () => { const r = await run(); return { data: r.data?.[0] ?? null, error: r.error } },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej),
    }
    return q
  }
  return {
    calls,
    async rpc(fn: string, args: Record<string, unknown>) {
      try {
        hit(fn, 'rpc')
        const keys = Object.keys(args)
        const r = await client.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`, keys.map(k => (args[k] !== null && typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k])))
        return { data: r.rows[0].r, error: null }
      } catch (e) { return { data: null, error: { message: (e as Error).message } } }
    },
    from(table: string) {
      if (!table.endsWith('_stage')) return chain(table)
      return {
        async insert(rows: Record<string, unknown>[]) {
          try {
            hit(table, 'table')
            const cols = Object.keys(rows[0]).map(x => `"${x}"`).join(',')
            await client.query(`insert into public.${table} (${cols}) select ${cols} from jsonb_populate_recordset(null::public.${table}, $1::jsonb)`, [JSON.stringify(rows)])
            return { error: null }
          } catch (e) { return { error: { message: (e as Error).message } } }
        },
      }
    },
  }
}

const HEADER = ['Inv No', 'Inv Date', 'Party Name', 'GSTIN', 'Item Code', 'Qty', 'Net Amount', 'Voucher Type']
const rowsOf = (...refs: string[]) => [HEADER, ...refs.map((r, i) => [r, `0${5 + i}/08/2026`, 'Al Noor Pharmacy', '', 'P100', '10', String(1000 + i), 'Sales Invoice'])]

async function newFile() {
  const id = randomUUID()
  await c.query(`insert into statement_files (id,org_id,distributor_id,filename,storage_path,sha256,period_start,period_end,kind) values ($1,$2,$3,'jul.csv','p',$4,'2026-07-01','2026-09-30','invoice')`, [id, org, dist, randomUUID()])
  // dates as text, the way the real client returns them
  return (await c.query(`select *, period_start::text ps, period_end::text pe from statement_files where id=$1`, [id])).rows.map(r => ({ ...r, period_start: r.ps, period_end: r.pe }))[0]
}
const args = (admin: unknown, file: Record<string, unknown>, rows: unknown[][], attempt?: { source: 'manual' | 'agent'; userId: string | null; label: string | null }) => ({
  admin: admin as never, db: admin as never, org: { id: org, reporting_currency: 'INR' }, file, rows, headerIdx: 0, map: autoMap(HEADER), ssMap: {}, order: 'dmy' as const, attempt,
})
const n = async (sql: string, p: unknown[] = []) => Number((await c.query(sql, p)).rows[0].n)
const lines = (f: string) => n('select count(*) n from statement_lines where file_id=$1', [f])
const stateOf = async (f: string) => (await c.query('select status,row_count,error from statement_files where id=$1', [f])).rows[0]

beforeAll(async () => {
  c = await resetDatabase()
  for (const k of ['platform', 'admin']) U[k] = await newUser(c, `${k}@pa.dev`)
  await c.query('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org, U.admin])
  })
  dist = (await c.query(`insert into distributors (org_id,name) values ($1,'Gulf Med') returning id`, [org])).rows[0].id
  pharm = (await c.query(`insert into pharmacies (org_id,code,registered_name,country) values ($1,'PH1','Al Noor Pharmacy','IN') returning id`, [org])).rows[0].id
})
afterAll(async () => { await c.end() })

describe('extractFile as an attempt', () => {
  it('manual entry: publishes one complete result and records who did it', async () => {
    const f = await newFile()
    const r = await extractFile(args(fakeAdmin(c), f, rowsOf('M-1', 'M-2', 'M-3'), { source: 'manual', userId: U.admin, label: null }))
    expect(r.ok).toBe(true)
    expect(await lines(f.id)).toBe(3)
    expect(await stateOf(f.id)).toMatchObject({ status: 'extracted', row_count: 3 })
    const a = (await c.query('select source,kind,triggered_by,status,rows_published,params from statement_attempts where file_id=$1', [f.id])).rows
    expect(a).toHaveLength(1)
    expect(a[0]).toMatchObject({ source: 'manual', kind: 'new', triggered_by: U.admin, status: 'succeeded', rows_published: 3 })
    expect(a[0].params.headerIdx).toBe(0)   // saved so a retry repeats the same extraction
    expect(r.attemptId).toBeTruthy()
  })

  it('agent entry: same guarantees, recorded as the agent source', async () => {
    const f = await newFile()
    const r = await extractFile(args(fakeAdmin(c), f, rowsOf('A-1', 'A-2'), { source: 'agent', userId: null, label: 'Mailbox' }))
    expect(r.ok).toBe(true)
    expect((await c.query('select source,trigger_label,triggered_by from statement_attempts where file_id=$1', [f.id])).rows[0]).toMatchObject({ source: 'agent', trigger_label: 'Mailbox', triggered_by: null })
    expect(await lines(f.id)).toBe(2)
  })

  for (const fault of [{ table: 'statement_lines_stage' }, { table: 'match_exceptions_stage' }, { rpc: 'publish_statement_attempt' }] as Fault[]) {
    it(`failure at ${fault.table ?? fault.rpc}: shows failed with a reason, nothing visible; a retry of the same file publishes once`, async () => {
      const tag = randomUUID().slice(0, 6)
      // a row already imported from an earlier file produces a review item (a duplicate note), so every write stage has something to write
      const seed = await newFile()
      expect((await extractFile(args(fakeAdmin(c), seed, rowsOf(`${tag}-0`), { source: 'manual', userId: U.admin, label: null }))).ok).toBe(true)
      const f = await newFile()
      const rows = rowsOf(`${tag}-0`, `${tag}-1`, `${tag}-2`, `${tag}-3`, `${tag}-4`)
      const bad = await extractFile(args(fakeAdmin(c, fault), f, rows, { source: 'manual', userId: U.admin, label: null }))
      expect(bad.ok).toBe(false)
      expect(bad.message).toMatch(/nothing was saved/i)
      expect(await lines(f.id)).toBe(0)
      expect(await n('select count(*) n from match_exceptions e join statement_lines l on l.id=e.line_id where l.file_id=$1', [f.id])).toBe(0)
      expect(await n('select count(*) n from statement_lines_stage s join statement_attempts a on a.id=s.attempt_id where a.file_id=$1', [f.id])).toBe(0)
      expect(await stateOf(f.id)).toMatchObject({ status: 'failed', row_count: null })
      expect((await stateOf(f.id)).error).toMatch(/nothing was saved/i)

      const ok = await extractFile(args(fakeAdmin(c), f, rows, { source: 'manual', userId: U.admin, label: 'retry' }))
      expect(ok.ok).toBe(true)
      expect(await lines(f.id)).toBe(4)
      expect(await n('select count(*) n from match_exceptions where kind=\'duplicate\' and detail like $1', [`%${tag}%`]) + await n(`select count(*) n from match_exceptions where kind='duplicate' and detail like '%already imported%' and org_id=$1`, [org])).toBeGreaterThanOrEqual(1)
      const att = (await c.query('select kind,status from statement_attempts where file_id=$1 order by started_at', [f.id])).rows
      expect(att.map(a => `${a.kind}:${a.status}`)).toEqual(['new:failed', 'retry:succeeded'])
    })
  }

  it('a failure after a product alias was proposed makes no permanent change to the product list', async () => {
    const f = await newFile()
    const prod = (await c.query(`insert into products (org_id,code,name,aliases) values ($1,'AL1','Alpha 10',array[]::text[]) returning id`, [org])).rows[0].id
    // drive the same stage-and-publish step the pipeline uses, with an alias attached, and fail the publish
    const { stageAndPublish, beginAttempt, failAttempt } = await import('../../lib/statements/attempt')
    const bad = fakeAdmin(c, { rpc: 'publish_statement_attempt' }) as never
    const b = await beginAttempt(bad, { orgId: org, fileId: f.id, source: 'agent', userId: null, label: null, params: {} })
    if (b.state !== 'started') throw new Error('x')
    const line = { id: randomUUID(), org_id: org, file_id: f.id, distributor_id: dist, line_no: 1, doc_type: 'invoice', invoice_ref: 'Z', txn_date: '2026-07-05', pharmacy_name_raw: 'x', value: 5, currency: 'INR', match_status: 'floating', dedupe_key: randomUUID() }
    await expect(stageAndPublish(bad, b.id, { lines: [line], exceptions: [], aliases: [{ product_id: prod, add: ['alpha ten'] }], status: 'extracted', note: '', counts: {} })).rejects.toThrow()
    await failAttempt(fakeAdmin(c) as never, b.id, 'x')
    expect((await c.query('select aliases from products where id=$1', [prod])).rows[0].aliases).toEqual([])
    const good = fakeAdmin(c) as never
    const r = await beginAttempt(good, { orgId: org, fileId: f.id, source: 'agent', userId: null, label: null, params: {} })
    if (r.state !== 'started') throw new Error('x')
    await stageAndPublish(good, r.id, { lines: [{ ...line, id: randomUUID(), dedupe_key: randomUUID() }], exceptions: [], aliases: [{ product_id: prod, add: ['alpha ten'] }], status: 'extracted', note: '', counts: {} })
    expect((await c.query('select aliases from products where id=$1', [prod])).rows[0].aliases).toEqual(['alpha ten'])
  })

  it('two submissions of the same file at once: one result, both can point to the same statement', async () => {
    const f = await newFile()
    const c2 = await connect()
    try {
      const rows = rowsOf('C-1', 'C-2', 'C-3', 'C-4')
      const [x, y] = await Promise.all([
        extractFile(args(fakeAdmin(c), f, rows, { source: 'manual', userId: U.admin, label: null })),
        extractFile(args(fakeAdmin(c2), f, rows, { source: 'agent', userId: null, label: 'Webhook' })),
      ])
      expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1)
      const other = x.ok ? y : x
      expect(other.inProgress || other.already).toBe(true)
      expect(other.attemptId).toBeTruthy()
      expect(await lines(f.id)).toBe(4)
      expect(await n(`select count(*) n from statement_attempts where file_id=$1 and status='succeeded'`, [f.id])).toBe(1)
    } finally { await c2.end() }
  })

  it('submitting a file that already has its result changes nothing and points to it', async () => {
    const f = await newFile()
    const first = await extractFile(args(fakeAdmin(c), f, rowsOf('D-1', 'D-2'), { source: 'manual', userId: U.admin, label: null }))
    const again = await extractFile(args(fakeAdmin(c), f, rowsOf('D-1', 'D-2'), { source: 'agent', userId: null, label: 'Mailbox' }))
    expect(again).toMatchObject({ ok: false, already: true, attemptId: first.attemptId })
    expect(await lines(f.id)).toBe(2)
  })

  it('a second file that overlaps rows already imported counts them once and explains it', async () => {
    const f1 = await newFile()
    const f2 = await newFile()
    expect((await extractFile(args(fakeAdmin(c), f1, rowsOf('O-1', 'O-2', 'O-3', 'O-4'), { source: 'manual', userId: U.admin, label: null }))).ok).toBe(true)
    const r = await extractFile(args(fakeAdmin(c), f2, [...rowsOf('O-3', 'O-4'), ['O-5', '08/08/2026', 'Al Noor Pharmacy', '', 'P100', '10', '1500', 'Sales Invoice']], { source: 'manual', userId: U.admin, label: null }))
    expect(r.ok).toBe(true)
    expect(r.counts.alreadyImported).toBe(2)
    expect(await lines(f2.id)).toBe(1)
    expect(await n(`select count(*) n from statement_lines where invoice_ref in ('O-1','O-2','O-3','O-4','O-5')`)).toBe(5)   // each counted once in the ledger
    expect(await n(`select count(*) n from match_exceptions where kind='duplicate' and detail like '%already imported%'`)).toBeGreaterThanOrEqual(1)
  })

  it('an interrupted import is closed and the file can be retried; a finished one is never touched', async () => {
    const f = await newFile()
    const adm = fakeAdmin(c) as never
    const { beginAttempt, reapStale } = await import('../../lib/statements/attempt')
    const b = await beginAttempt(adm, { orgId: org, fileId: f.id, source: 'agent', userId: null, label: 'Mailbox', params: {} })
    if (b.state !== 'started') throw new Error('x')
    expect((await extractFile(args(fakeAdmin(c), f, rowsOf('S-1'), undefined))).inProgress).toBe(true)   // still fresh: not started twice
    await c.query(`update statement_attempts set heartbeat_at = now() - interval '20 minutes' where id=$1`, [b.id])
    await reapStale(adm, org)
    expect(await stateOf(f.id)).toMatchObject({ status: 'failed' })
    const r = await extractFile(args(fakeAdmin(c), f, rowsOf('S-1'), undefined))
    expect(r.ok).toBe(true)
    expect(await lines(f.id)).toBe(1)
  })
})

describe('every source row is accounted for', () => {
  const row = (ref: string, amt: string, o: { date?: string; chem?: string; type?: string } = {}) =>
    [ref, o.date ?? '10/08/2026', o.chem ?? 'Al Noor Pharmacy', '', 'P100', '10', amt, o.type ?? 'Sales Invoice']
  const src = async (f: string) => (await c.query('select row_no,outcome,reason,classification,line_id,amount from statement_source_rows where file_id=$1 order by row_no', [f])).rows
  const summary = async (f: string) => (await c.query('select public.statement_source_summary($1) s', [f])).rows[0].s

  it('imported, duplicate, unreadable and excluded rows all appear, and the amounts add up', async () => {
    const f = await newFile()
    const t = randomUUID().slice(0, 6)
    const data = [HEADER,
      row(`S1-${t}`, '1000'),
      row(`S2-${t}`, '2000', { chem: 'Zzqx Unknown Chemist' }),
      row(`S1-${t}`, '1000'),                       // repeats row 2
      row(`S3-${t}`, 'abc'),                        // unreadable value
      row(`S4-${t}`, '500', { date: '10/01/2020' }), // outside the period
      row(`S5-${t}`, '-300', { type: 'Credit Note' }),
    ]
    const r = await extractFile(args(fakeAdmin(c), f, data, { source: 'manual', userId: U.admin, label: null }))
    expect(r.ok).toBe(true)
    const rows = await src(f.id)
    expect(rows).toHaveLength(data.length - 1)       // every data row, none lost
    expect(rows.map(x => x.row_no)).toEqual([2, 3, 4, 5, 6, 7])
    const by = (k: string) => rows.filter(x => x.outcome === k)
    expect(by('imported').map(x => x.row_no)).toEqual([2, 3, 7])
    expect(by('duplicate').map(x => x.row_no)).toEqual([4])
    expect(by('unreadable').map(x => x.row_no)).toEqual([5])
    expect(by('unreadable')[0].amount).toBeNull()    // unknown, not zero
    expect(by('excluded').map(x => x.row_no)).toEqual([6])
    expect(rows.find(x => x.row_no === 3)!.classification).toBe('floating')
    expect(rows.find(x => x.row_no === 2)!.line_id).toBeTruthy()
    // imported amounts equal the saved lines, same sign convention
    const s = await summary(f.id)
    const imp = s.rows.find((x: { outcome: string }) => x.outcome === 'imported')
    expect(Number(imp.amount)).toBeCloseTo(Number(s.lines.value), 2)
    expect(Number(s.lines.value)).toBeCloseTo(1000 + 2000 - 300, 2)
    expect(imp.rows).toBe(s.lines.n)
  })

  it('batch, expiry, rate, scheme, free quantity and tax become real columns on the source row', async () => {
    const f = await newFile()
    const t = randomUUID().slice(0, 6)
    const header = [...HEADER, 'Batch No', 'Expiry Date', 'Rate', 'Scheme %', 'Free Qty', 'CGST', 'SGST']
    const data = [header,
      [...row(`B1-${t}`, '1000'), 'B77', '31-10-2027', '100.00', '5', '1', '30', '30'],
      row(`B2-${t}`, '500').concat(['', '', '', '', '', '', '']),
    ]
    const r = await extractFile(args(fakeAdmin(c), f, data, { source: 'manual', userId: U.admin, label: null }))
    expect(r.ok).toBe(true)
    const q = (await c.query('select row_no,batch_no,expiry_date::text,rate,scheme_pct,free_qty,tax_amount from statement_source_rows where file_id=$1 order by row_no', [f.id])).rows
    expect(q[0]).toMatchObject({ row_no: 2, batch_no: 'B77', expiry_date: '2027-10-31' })
    expect(Number(q[0].rate)).toBe(100); expect(Number(q[0].scheme_pct)).toBe(5); expect(Number(q[0].free_qty)).toBe(1); expect(Number(q[0].tax_amount)).toBe(60)
    expect(q[1]).toMatchObject({ batch_no: null, expiry_date: null, rate: null, tax_amount: null })   // a row without them stays empty
  })

  it('a row already imported from another file is a duplicate that names that file', async () => {
    const t = randomUUID().slice(0, 6)
    const f1 = await newFile()
    await extractFile(args(fakeAdmin(c), f1, [HEADER, row(`X1-${t}`, '700')], { source: 'manual', userId: U.admin, label: null }))
    const f2 = await newFile()
    await extractFile(args(fakeAdmin(c), f2, [HEADER, row(`X1-${t}`, '700'), row(`X2-${t}`, '800')], { source: 'manual', userId: U.admin, label: null }))
    const rows = await src(f2.id)
    expect(rows.map(x => x.outcome)).toEqual(['duplicate', 'imported'])
    expect(rows[0].reason).toMatch(/Already imported from jul\.csv/)
  })

  it('source rows are published with the lines or not at all', async () => {
    const f = await newFile()
    const t = randomUUID().slice(0, 6)
    const r = await extractFile(args(fakeAdmin(c, { table: 'statement_source_rows_stage' }), f, [HEADER, row(`F1-${t}`, '100')], { source: 'manual', userId: U.admin, label: null }))
    expect(r.ok).toBe(false)
    expect(await lines(f.id)).toBe(0)
    expect(await src(f.id)).toHaveLength(0)
    expect(await n('select count(*) n from statement_source_rows_stage')).toBe(0)
  })

  it('publish refuses when the staged source rows do not match the count', async () => {
    const f = await newFile()
    const a = (await c.query(`select public.begin_statement_attempt($1,$2,'manual',null,null,'{}'::jsonb) r`, [org, f.id])).rows[0].r
    const p = c.query(`select public.publish_statement_attempt($1,'extracted',0,0,'','{}'::jsonb,'[]'::jsonb,3)`, [a.attempt_id])
    await expect(p).rejects.toThrow(/incomplete/)
  })
})
