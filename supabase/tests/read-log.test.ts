import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, denied, newUser } from './helpers'
import { groupByFile, logToRows, modelFromNote, storyOf, type LogRow } from '../../lib/statements/readstory'

const row = (o: Partial<LogRow> & { id: number; at: string; event: LogRow['event'] }): LogRow => ({
  file_id: 'f1', sha256: 'abc', filename: 'Ferns November.pdf', distributor_name: 'Ferns', period_start: '2026-11-01', period_end: '2026-11-30', actor_name: 'Nishant', method: null, model: null, details: {}, ...o,
})
const cats = (a: number, av: number) => ({ commissionable: { lines: a, value: av }, no_doctor: { lines: 2, value: 200 }, floating: { lines: 35, value: 3500 }, no_product: { lines: 0, value: 0 } })

describe('read log stories', () => {
  const rows: LogRow[] = [
    row({ id: 1, at: '2026-12-13T08:25:00Z', event: 'uploaded' }),
    row({ id: 2, at: '2026-12-13T08:27:00Z', event: 'read', method: 'ai', details: { rows: 135, note: 'Read from the page images (anthropic/claude-haiku-5-5) and checked. The rows add up to 100.00 and the statement prints a total of 100.00: they match.' } }),
    row({ id: 3, at: '2026-12-13T08:29:00Z', event: 'extracted', details: { lines: 97, exception: 21, skipped: 0, currency: 'INR', categories: cats(40, 55515.04) } }),
    row({ id: 4, at: '2026-12-13T08:40:00Z', event: 'cleared', details: { lines: 97 } }),
    row({ id: 5, at: '2026-12-13T08:41:00Z', event: 'read', method: 'ai', details: { rows: 135, note: 'Read from the page images (anthropic/claude-haiku-5-5).' } }),
    row({ id: 6, at: '2026-12-13T08:43:00Z', event: 'extracted', details: { lines: 135, exception: 8, currency: 'INR', categories: cats(48, 61200) } }),
  ]
  it('tells each event in plain words', () => {
    expect(storyOf(rows[1])).toContain('page images (anthropic/claude-haiku-5-5)')
    expect(storyOf(rows[1])).toContain('135 rows found')
    expect(storyOf(rows[2])).toMatch(/97 lines saved.*A \(commissionable\): 40 lines.*21 held back/)
    expect(storyOf(rows[3])).toContain('97 extracted lines removed')
    expect(storyOf(row({ id: 9, at: 'x', event: 'duplicate', details: { existing: 'Ferns.pdf' } }))).toContain('refused')
    expect(storyOf(row({ id: 9, at: 'x', event: 'deleted', details: { lines: 5 } }))).toContain('this log stays')
  })
  it('groups by file fingerprint and compares extractions', () => {
    const g = groupByFile(rows)
    expect(g).toHaveLength(1)
    expect(g[0].runs).toHaveLength(2)
    expect(g[0].runs[0]).toMatchObject({ rows: 97, held: 21, model: 'anthropic/claude-haiku-5-5', total: 'match' })
    expect(g[0].runs[1].cats?.commissionable.value).toBe(61200)
    expect(g[0].changed).toBe(true)
  })
  it('does not call identical runs different', () => {
    const same = [row({ id: 1, at: '2026-12-13T08:00:00Z', event: 'extracted', details: { lines: 10, categories: cats(5, 50) } }), row({ id: 2, at: '2026-12-13T09:00:00Z', event: 'extracted', details: { lines: 10, categories: cats(5, 50) } })]
    expect(groupByFile(same)[0].changed).toBe(false)
  })
  it('keeps a deleted file readable: no link to the file is needed', () => {
    const g = groupByFile([row({ id: 1, at: '2026-12-13T08:00:00Z', event: 'deleted', file_id: null, details: { lines: 3 } })])
    expect(g[0].filename).toBe('Ferns November.pdf')
  })
  it('exports one row per event with a header', () => {
    const out = logToRows(rows)
    expect(out[0][0]).toBe('time_utc'); expect(out).toHaveLength(7)
    expect(out[3][10]).toBe(55515.04)
  })
  it('finds the model in a note', () => { expect(modelFromNote('Read from the page images (google/gemini-flash-latest) and')).toBe('google/gemini-flash-latest'); expect(modelFromNote('Read by code')).toBeNull() })
})

describe('statement_read_log table', () => {
  let c: Client, org = '', admin = '', viewer = ''
  beforeAll(async () => {
    c = await resetDatabase()
    const platform = await newUser(c, 'p@rl.dev'); admin = await newUser(c, 'a@rl.dev'); viewer = await newUser(c, 'v@rl.dev')
    await c.query('insert into platform_admins (user_id) values ($1)', [platform])
    await asUser(c, platform, async () => { /* rolled back: only checks the call works */ })
    await c.query('begin')
    await c.query(`set local role authenticated`); await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: platform, role: 'authenticated', aal: 'aal2' })])
    org = (await c.query(`select platform_create_organization('Nemus','nemus','AE','AED') id`)).rows[0].id
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org, admin])
    await c.query(`select platform_add_member($1,$2,'Viewer')`, [org, viewer])
    await c.query('commit')
    await c.query(`update memberships set status='active' where org_id=$1`, [org])
    await c.query(`insert into statement_read_log (org_id,event,filename,sha256,details) values ($1,'uploaded','a.pdf','abc','{}')`, [org])
  })
  afterAll(async () => { await c.end() })
  it('can be read by people with audit access only', async () => {
    expect(await asUser(c, admin, async () => (await c.query('select count(*)::int n from statement_read_log')).rows[0].n)).toBe(1)
    expect(await asUser(c, viewer, async () => (await c.query('select count(*)::int n from statement_read_log')).rows[0].n)).toBe(0)
  })
  it('cannot be written or edited by a person', async () => {
    await asUser(c, admin, async () => {
      await denied(c, () => c.query(`insert into statement_read_log (org_id,event,filename) values ($1,'uploaded','x')`, [org]))
    })
  })
  it('is append-only: an edit is refused', async () => {
    await expect(c.query(`update statement_read_log set filename='b.pdf'`)).rejects.toThrow(/append-only/)
  })
  it('keeps its story when a statement is removed (no link to the file)', async () => {
    await c.query(`insert into statement_read_log (org_id,event,filename,file_id) values ($1,'deleted','gone.pdf',gen_random_uuid())`, [org])
    expect((await c.query(`select count(*)::int n from statement_read_log where filename='gone.pdf'`)).rows[0].n).toBe(1)
  })
})
