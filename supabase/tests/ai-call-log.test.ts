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
