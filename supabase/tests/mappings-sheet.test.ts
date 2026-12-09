import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

describe('mappings sheet', () => {
  const sql = readFileSync('supabase/migrations/20260101000048_doctor_chemist_links.sql', 'utf8')
  it('migration only adds a security_invoker view', () => {
    expect(sql).toMatch(/create or replace view public\.doctor_chemist_links/)
    expect(sql).toMatch(/security_invoker = true/)
    expect(sql).not.toMatch(/drop\s|alter table|delete from|update\s+public/i)
    expect(sql).toMatch(/revoke all on public\.doctor_chemist_links from anon/)
  })
  it('page reads the view and is permission-gated', () => {
    const page = readFileSync('app/o/[slug]/mappings/page.tsx', 'utf8')
    expect(page).toContain("from('doctor_chemist_links')")
    expect(page).toContain("requirePerm(ctx, 'pharmacies.view')")
    expect(readFileSync('lib/permissions.ts', 'utf8')).toContain("href: '/mappings'")
  })
})
