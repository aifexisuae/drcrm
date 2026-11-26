import { describe, it, expect } from 'vitest'
import { makeTrace } from '../../lib/agent/trace'

// A stand-in for the database client that remembers what was inserted.
function fake(rows: Record<string, unknown>[], failInsert = false) {
  return { from: () => ({ insert: (r: Record<string, unknown>) => (failInsert ? Promise.reject(new Error('down')) : (rows.push(r), Promise.resolve({ error: null }))), select: () => ({ eq: () => ({ gte: () => Promise.resolve({ data: [{ prompt_tokens: 100, completion_tokens: 50 }] }) }) }) }) } as never
}
const base = { orgId: 'o', sourceId: 's', itemId: 'i' }

describe('agent live trace', () => {
  it('closes every stage a file never reached and then writes the result', async () => {
    const rows: Record<string, unknown>[] = []
    const t = makeTrace(fake(rows), base)
    await t.emit('receive', 'ok', 'downloaded')
    await t.emit('rule', 'warn', 'No rule matched')
    await t.finish({ status: 'skipped', reason: 'No rule matched this file.' })
    const last = (s: string) => [...rows].reverse().find(r => r.stage === s)
    expect(last('ai')?.state).toBe('skip')
    expect(last('store')?.state).toBe('skip')
    expect(last('match')?.state).toBe('skip')
    expect(last('result')).toMatchObject({ state: 'warn', message: 'No rule matched this file.' })
    expect(rows.filter(r => r.stage === 'receive').length).toBe(1)
  })
  it('a stage left running when the file stops is marked as the reason, not skipped', async () => {
    const rows: Record<string, unknown>[] = []
    const t = makeTrace(fake(rows), base)
    await t.emit('extract', 'running')
    await t.finish({ status: 'needs_review', reason: 'Not extracted automatically: 2 unreadable row(s).' })
    expect([...rows].reverse().find(r => r.stage === 'extract')).toMatchObject({ state: 'warn', message: 'Not extracted automatically: 2 unreadable row(s).' })
  })
  it('a failed file shows failed stages and a failed result', async () => {
    const rows: Record<string, unknown>[] = []
    const t = makeTrace(fake(rows), base)
    await t.emit('store', 'running')
    await t.finish({ status: 'failed', reason: 'Could not store the file' })
    expect([...rows].reverse().find(r => r.stage === 'store')?.state).toBe('fail')
    expect([...rows].reverse().find(r => r.stage === 'result')?.state).toBe('fail')
  })
  it('a database failure never stops the import', async () => {
    const t = makeTrace(fake([], true), base)
    await expect(t.emit('rule', 'ok')).resolves.toBeUndefined()
    await expect(t.finish({ status: 'extracted' })).resolves.toBeUndefined()
  })
  it('sums the tokens the AI used since a moment', async () => {
    expect(await makeTrace(fake([]), base).tokensSince(new Date())).toBe(150)
  })
})
