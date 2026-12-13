import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { runModelTest, explainFailure, fmtMs } from '../../lib/ai/modeltest'

describe('testing one model', () => {
  it('a reply is a pass, with the time it took and a short reply', async () => {
    let t = 1000
    const r = await runModelTest(async () => { t += 1400; return { text: '  OK\n' } }, () => t)
    expect(r).toEqual({ ok: true, ms: 1400, reply: 'OK' })
  })
  it('an error is a fail with the reason in plain words', async () => {
    const e = Object.assign(new Error('Quota or credits exhausted: ...'), { status: 429 })
    const r = await runModelTest(async () => { throw e })
    expect(r.ok).toBe(false); expect((r as { why: string }).why).toMatch(/Quota or rate limit reached \(HTTP 429\)/)
  })
  it('explains the usual causes', () => {
    expect(explainFailure(Object.assign(new Error('x'), { status: 401 }))).toMatch(/key was refused/)
    expect(explainFailure(new Error('HTTP 404: model does not exist'))).toMatch(/does not know this model/)
    expect(explainFailure(Object.assign(new Error('Network error: timeout'), { status: 408 }))).toMatch(/No answer in time/)
    expect(explainFailure(new Error('No API key is set for this model.'))).toMatch(/No API key/)
    expect(explainFailure(new Error('weird '.repeat(60))).length).toBeLessThanOrEqual(140)
  })
  it('formats times', () => { expect(fmtMs(420)).toBe('420 ms'); expect(fmtMs(1400)).toBe('1.4 s') })
})

describe('wiring', () => {
  const act = readFileSync('app/o/[slug]/ai/actions.ts', 'utf8'), page = readFileSync('app/o/[slug]/ai/page.tsx', 'utf8')
  it('the test action needs ai.use, reads only this organisation\'s model, and changes nothing', () => {
    const body = act.slice(act.indexOf('export async function testModel'))
    expect(body).toContain("assertPerm(sb, org.id, 'ai.use')"); expect(body).toContain(".eq('org_id', org.id)")
    expect(body).not.toMatch(/\.(insert|update|upsert|delete)\(/)
  })
  it('every model line has a Test button for people who may use AI; the + Add model button opens the dialog; the old Add card is gone', () => {
    expect(page).toContain('testModel.bind(null, slug, m.id)'); expect(page).toContain('{use && <form action={testModel')
    expect(page).toContain('aim-plus'); expect(page).toContain('Add a model</h2>'); expect(page).not.toContain('<summary style={{ cursor: \'pointer\', fontWeight: 600 }}>Add a model</summary>')
    expect(page).toContain('addChosenModel.bind(null, slug'); expect(page).toContain('addModel.bind(null, slug')
  })
  it('the whole-chain test box is still there', () => { expect(page).toContain('Test the models') })
})

import { anthropicBody, googleBody } from '@/lib/ai/providers'
describe('statement reads ask for the same answer every time (temperature 0)', () => {
  const msgs = [{ role: 'user' as const, content: 'x' }]
  it('is sent when given and left out otherwise', () => {
    expect((anthropicBody('m', 10, msgs, 0) as { temperature?: number }).temperature).toBe(0)
    expect('temperature' in anthropicBody('m', 10, msgs)).toBe(false)
    expect(googleBody(10, msgs, 0).generationConfig).toEqual({ maxOutputTokens: 10, temperature: 0 })
    expect(googleBody(10, msgs).generationConfig).toEqual({ maxOutputTokens: 10 })
  })
})

import { vi, afterEach } from 'vitest'
import { callProvider } from '@/lib/ai/providers'
describe('a model that refuses the temperature setting is asked again without it', () => {
  afterEach(() => vi.unstubAllGlobals())
  const ok = () => new Response(JSON.stringify({ content: [{ type: 'text', text: 'OK' }], usage: { input_tokens: 1, output_tokens: 1 }, stop_reason: 'end_turn' }), { status: 200 })
  it('retries once with no temperature', async () => {
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body))
      return bodies.length === 1 ? new Response('{"error":{"message":"temperature is not supported for this model"}}', { status: 400 }) : ok()
    }))
    const r = await callProvider('anthropic', 'm', 'k', [{ role: 'user', content: 'x' }], 10, 5000, 0)
    expect(r.text).toBe('OK')
    expect(bodies).toHaveLength(2)
    expect('temperature' in bodies[0]).toBe(true)
    expect('temperature' in bodies[1]).toBe(false)
  })
  it('does not retry other errors', async () => {
    const f = vi.fn(async () => new Response('{"error":"bad key"}', { status: 401 }))
    vi.stubGlobal('fetch', f)
    await expect(callProvider('anthropic', 'm', 'k', [{ role: 'user', content: 'x' }], 10, 5000, 0)).rejects.toThrow()
    expect(f).toHaveBeenCalledTimes(1)
  })
})
