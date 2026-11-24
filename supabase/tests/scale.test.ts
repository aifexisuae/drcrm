import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { mapPool, chunk, pageAllWaves } from '../../lib/parallel'
import { resetDatabase, newUser, asUserCommit } from './helpers'

describe('parallel helpers', () => {
  it('mapPool respects the concurrency limit and keeps order', async () => {
    let live = 0, peak = 0
    const out = await mapPool([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 3, async n => { live++; peak = Math.max(peak, live); await new Promise(r => setTimeout(r, 5)); live--; return n * 2 })
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14, 16, 18, 20]); expect(peak).toBeLessThanOrEqual(3)
  })
  it('mapPool stops on the first failure and rethrows', async () => {
    let started = 0
    await expect(mapPool(Array.from({ length: 50 }, (_, i) => i), 2, async i => { started++; if (i === 3) throw new Error('boom'); await new Promise(r => setTimeout(r, 2)) })).rejects.toThrow('boom')
    expect(started).toBeLessThan(50)
  })
  it('chunk splits evenly', () => { expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]) })
  it('pageAllWaves reads 100,000 rows in order, 1000 per page, in waves', async () => {
    const total = 100_000; let calls = 0, inflight = 0, peak = 0
    const rows = await pageAllWaves<number>(async (from, to) => {
      calls++; inflight++; peak = Math.max(peak, inflight); await new Promise(r => setTimeout(r, 1)); inflight--
      const data: number[] = []; for (let i = from; i <= Math.min(to, total - 1); i++) data.push(i)
      return { data }
    })
    expect(rows.length).toBe(total); expect(rows[0]).toBe(0); expect(rows[total - 1]).toBe(total - 1)
    expect(peak).toBeLessThanOrEqual(6); expect(calls).toBeLessThanOrEqual(108)
  })
  it('pageAllWaves surfaces a failed page', async () => {
    await expect(pageAllWaves<number>(async from => from === 2000 ? { data: null, error: { message: 'db down' } } : { data: Array(1000).fill(1) })).rejects.toThrow('db down')
  })
})

describe('lines_in_other_settlements', () => {
  let c: Client
  beforeAll(async () => { c = await resetDatabase() })
  afterAll(async () => { await c.end() })
  it('is callable by the service role only', async () => {
    const u = await newUser(c, 'a@t.dev')
    const r = await c.query(`select has_function_privilege('authenticated','public.lines_in_other_settlements(uuid,uuid[],date,date,uuid)','execute') a,
                              has_function_privilege('service_role','public.lines_in_other_settlements(uuid,uuid[],date,date,uuid)','execute') s`)
    expect(r.rows[0]).toEqual({ a: false, s: true })
    expect(u).toBeTruthy(); void asUserCommit
  })
})
