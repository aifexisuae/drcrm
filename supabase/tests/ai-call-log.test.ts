import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
const sql = readFileSync('supabase/migrations/20260101000047_ai_call_log.sql', 'utf8')
const router = readFileSync('lib/ai/router.ts', 'utf8')
describe('AI call log', () => {
  it('migration is additive only', () => {
    expect(sql).not.toMatch(/drop\s+(table|column)|delete\s+from/i)
    for (const c of ['file_id', 'request_note', 'response_excerpt']) expect(sql).toContain(`add column if not exists ${c}`)
  })
  it('router records the file, the request note and the response excerpt', () => {
    expect(router).toContain('file_id: opts.context?.fileId')
    expect(router).toContain('response_excerpt')
  })
})
describe('output limit for long replies', () => {
  it('statement reads ask for a larger output limit than the model default', () => {
    const pipe = readFileSync('lib/statements/pipeline.ts', 'utf8')
    expect(pipe).toMatch(/purpose: 'statement_pdf'[^\n]*minOutputTokens: 8000/)
    expect(router).toContain('Math.max(c.max_output_tokens ?? 1024, opts.minOutputTokens ?? 0)')
  })
})
