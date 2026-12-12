import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const page = readFileSync('app/o/[slug]/exceptions/page.tsx', 'utf8')
const actions = readFileSync('app/o/[slug]/exceptions/actions.ts', 'utf8')

describe('exceptions can be limited to one statement', () => {
  it('the statement page links to its own exceptions only', () => {
    expect(readFileSync('app/o/[slug]/statements/[id]/page.tsx', 'utf8')).toContain('/exceptions?file=${id}')
  })
  it('the exceptions page filters by the statement: open exceptions whose line belongs to that file, with a Show all switch', () => {
    expect(page).toMatch(/\.eq\('file_id', file\)/)
    expect(page).toMatch(/inFile\.has\(o\.line_id\)/)
    expect(page).toContain('Show all exceptions')
    expect(page).toContain('Showing only the exceptions of')
    expect(page).toMatch(/\^\[0-9a-f-\]\{36\}\$/i)          // the file id is validated as a uuid
  })
  it('every action keeps you inside the statement afterwards, and every form sends the filter', () => {
    expect(actions).not.toMatch(/path\(slug\)/)
    expect(actions).toMatch(/\?file=\$\{f\}/)
    expect((page.match(/name="file" value=\{file\}/g) ?? []).length).toBeGreaterThanOrEqual(4)
    expect(readFileSync('components/BulkBar.tsx', 'utf8')).toContain('name="file" value={file}')
  })
  it('without a filter the page still shows every open exception, as before', () => {
    expect(page).toMatch(/\.eq\('status', 'open'\)\.order\('created_at'\)\.limit\(200\)/)
  })
})

describe('exceptions cards are compact', () => {
  it('uses the compact card layout and keeps every action', () => {
    expect(page).toContain('className="card exc"')
    for (const a of ['assignException', 'excludeException', 'acknowledgeException', 'investigateException']) expect(page).toContain(`action={${a}.bind(null, slug)}`)
    expect(page).toContain('name="save_alias"')
    expect(page).toContain('name="pharmacy_id"')
    expect(readFileSync('app/globals.css', 'utf8')).toContain('.exc-act')
  })
})
