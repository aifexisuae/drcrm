import { describe, it, expect } from 'vitest'
import { moveDestination, uniqueName, filedPath, joinPath, monthOf, folderFor } from '../../lib/agent/filing'
import { pickDefault, suggestPattern, globMatch } from '../../lib/agent/glob'
import { cleanConfig } from '../../lib/agent/rules'
import { makeTrace } from '../../lib/agent/trace'

const cfg = { move_processed: '/processed', move_review: '/review' }

describe('which handled files are moved', () => {
  it('stored, staged, read, extracted and already-had files go to processed', () => {
    for (const s of ['staged', 'read', 'extracted', 'duplicate']) expect(moveDestination(s, true, cfg)).toBe('processed')
  })
  it('a file that needs review goes to review only when a review folder is set', () => {
    expect(moveDestination('needs_review', true, cfg)).toBe('review')
    expect(moveDestination('needs_review', true, { move_processed: '/processed' })).toBeNull()
  })
  it('nothing is moved when the app holds no copy, when the file failed or had no rule, or when no folder is set', () => {
    expect(moveDestination('extracted', false, cfg)).toBeNull()
    expect(moveDestination('needs_review', false, cfg)).toBeNull()
    for (const s of ['failed', 'skipped', 'new', 'dismissed']) expect(moveDestination(s, true, cfg)).toBeNull()
    expect(moveDestination('extracted', true, {})).toBeNull()
  })
  it('folderFor reads the folder of each destination', () => {
    expect(folderFor(cfg, 'processed')).toBe('/processed'); expect(folderFor(cfg, 'review')).toBe('/review'); expect(folderFor({}, 'review')).toBe('')
  })
})

describe('names and paths', () => {
  it('a name already taken gets a number, keeping the extension', () => {
    expect(uniqueName('a.pdf', new Set())).toBe('a.pdf')
    expect(uniqueName('a.pdf', new Set(['a.pdf']))).toBe('a (2).pdf')
    expect(uniqueName('a.pdf', new Set(['a.pdf', 'a (2).pdf']))).toBe('a (3).pdf')
    expect(uniqueName('noext', new Set(['noext']))).toBe('noext (2)')
  })
  it('joins folders with single slashes and takes the month from a period', () => {
    expect(joinPath('/in/', '/processed', '2026-10')).toBe('/in/processed/2026-10')
    expect(joinPath('/processed', '')).toBe('/processed')
    expect(monthOf('2026-10-01')).toBe('2026-10'); expect(monthOf(null, new Date('2026-11-05T00:00:00Z'))).toBe('2026-11')
  })
  it('files a stored path under processed or review, keeping the hash folder and name', () => {
    expect(filedPath('org1/ab12cd34ef56ab12/stmt.pdf', 'processed', '2026-10')).toBe('org1/processed/2026-10/ab12cd34ef56ab12/stmt.pdf')
    expect(filedPath('org1/processed/2026-10/ab12cd34ef56ab12/stmt.pdf', 'review', '2026-10')).toBe('org1/review/2026-10/ab12cd34ef56ab12/stmt.pdf')
    expect(filedPath('short', 'processed', '2026-10')).toBeNull()
  })
})

describe('source settings for moving files', () => {
  it('keeps the folders and the month option, and refuses unsafe ones', () => {
    const ok = cleanConfig('sftp', { host: 'files.example.com', user: 'u', directory: '/in', move_processed: '/processed', move_review: '/review', month_folders: 'on' })
    expect(ok.ok && ok.config).toMatchObject({ move_processed: '/processed', move_review: '/review', month_folders: true })
    expect(cleanConfig('sftp', { host: 'files.example.com', user: 'u', move_processed: '../x' }).ok).toBe(false)
    expect(cleanConfig('sftp', { host: 'files.example.com', user: 'u', move_processed: '/a', move_review: '/a' }).ok).toBe(false)
    const imap = cleanConfig('imap', { host: 'imap.gmail.com', user: 'u', move_processed: 'Processed' })
    expect(imap.ok && imap.config.move_processed).toBe('Processed')
    const off = cleanConfig('imap', { host: 'imap.gmail.com', user: 'u' })
    expect(off.ok && off.config.move_processed).toBe('')
  })
})

describe('my defaults', () => {
  const defs = [{ pattern: 'ABC*', position: 20, n: 'second' }, { pattern: 'ABC_stock*', position: 10, n: 'first' }, { pattern: 'XYZ|RSM', position: 30, n: 'third' }]
  it('the lowest order that fits the file name wins', () => {
    expect(pickDefault(defs, 'ABC_stock_Oct-2026.xlsx')?.n).toBe('first')
    expect(pickDefault(defs, 'ABC_Distributors_Oct-2026.pdf')?.n).toBe('second')
    expect(pickDefault(defs, 'rsm october.csv')?.n).toBe('third')
    expect(pickDefault(defs, 'unknown.csv')).toBeNull()
  })
  it('suggests a pattern from the leading letters of the file name', () => {
    expect(suggestPattern('ABC_Distributors_Oct-2026.pdf')).toBe('ABC*')
    expect(suggestPattern('statement_final.csv')).toBe('statement*')
    expect(suggestPattern('12_x.csv')).toBe('12_x')
    expect(globMatch(suggestPattern('ABC_Distributors_Oct-2026.pdf'), 'ABC_Distributors_Nov-2026.pdf')).toBe(true)
  })
})

describe('move stage of the live view', () => {
  it('is closed as not set up when a file never reached it, and is written before the result', async () => {
    const rows: Record<string, unknown>[] = []
    const admin = { from: () => ({ insert: (r: Record<string, unknown>) => (rows.push(r), Promise.resolve({ error: null })) }) } as never
    const t = makeTrace(admin, { orgId: 'o', sourceId: 's', itemId: 'i' })
    await t.finish({ status: 'extracted' })
    const mv = rows.findIndex(r => r.stage === 'move'), res = rows.findIndex(r => r.stage === 'result')
    expect(rows[mv]).toMatchObject({ state: 'skip', message: 'Not set up' })
    expect(mv).toBeLessThan(res)
  })
})
