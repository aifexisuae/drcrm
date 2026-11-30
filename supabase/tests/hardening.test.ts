import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { Client } from 'pg'
import ExcelJS from 'exceljs'
import { resetDatabase, asUser, denied, newUser } from './helpers'
import { safePath } from '@/lib/safe-path'
import { contentProblem } from '@/lib/statements/content'

vi.mock('server-only', () => ({}))
let c: Client
beforeAll(async () => { c = await resetDatabase() })
afterAll(async () => { await c.end() })
const q = (sql: string, p: unknown[] = []) => c.query(sql, p)

describe('redirect targets', () => {
  it('accepts paths on this site only', () => {
    expect(safePath('/o/nemus/sales?month=2026-11')).toBe('/o/nemus/sales?month=2026-11')
    for (const bad of ['//evil.com', '/\\evil.com', '/\\/evil.com', 'https://evil.com', 'javascript:alert(1)', '/a\nb', '/a\u0000b', '', null, undefined, '/%0d%0a'.replace('%0d%0a', '\r\n')]) {
      expect(safePath(bad as string, '/home')).toBe('/home')
    }
  })
})

describe('upload content check', () => {
  const xlsx = async () => { const wb = new ExcelJS.Workbook(); wb.addWorksheet('A').addRow(['a', 1]); return Buffer.from(await wb.xlsx.writeBuffer()) }
  it('accepts real files', async () => {
    expect(contentProblem('s.xlsx', await xlsx())).toBeNull()
    expect(contentProblem('s.csv', Buffer.from('a,b\n1,2\n'))).toBeNull()
    expect(contentProblem('s.pdf', Buffer.from('%PDF-1.7\n...'))).toBeNull()
  })
  it('refuses files that are not what their name says', async () => {
    expect(contentProblem('s.pdf', Buffer.from('MZ\x90\x00 exe'))).toMatch(/not a PDF/)
    expect(contentProblem('s.xlsx', Buffer.from('a,b\n1,2'))).toMatch(/not an Excel/)
    expect(contentProblem('s.xlsx', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))).toMatch(/old Excel/)
    expect(contentProblem('s.csv', Buffer.from('MZ\x90\x00\x03'))).toMatch(/not a text file/)
    expect(contentProblem('s.csv', Buffer.from([0x61, 0x2c, 0x00, 0x62]))).toMatch(/not a text file/)
    expect(contentProblem('s.csv', Buffer.from('PK\x03\x04abc'))).toMatch(/workbook named \.csv/)
    expect(contentProblem('s.csv', Buffer.from('%PDF-1.4'))).toMatch(/PDF named \.csv/)
    expect(contentProblem('s.csv', Buffer.from([0xff, 0xfe, 0x61, 0x00]))).toMatch(/UTF-16/)
    expect(contentProblem('s.exe', Buffer.from('x'))).toMatch(/CSV, XLSX or PDF/)
  })
  it('refuses a workbook that carries macros, and a damaged one', async () => {
    const good = await xlsx()
    expect(contentProblem('s.xlsx', good.subarray(0, good.length - 30))).toMatch(/damaged/)
    // a zip whose directory lists a macro part
    const name = Buffer.from('xl/vbaProject.bin')
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(name.length, 26)
    const cen = Buffer.alloc(46); cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(0, 42)
    const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(cen.length + name.length, 12); eocd.writeUInt32LE(local.length + name.length, 16)
    expect(contentProblem('s.xlsx', Buffer.concat([local, name, cen, name, eocd]))).toMatch(/macros/)
  })
})

describe('sign-in throttle', () => {
  it('blocks after the limit and clears on demand', async () => {
    expect(Number((await q(`select throttle_wait('k1') w`)).rows[0].w)).toBe(0)
    for (let i = 0; i < 2; i++) expect(Number((await q(`select throttle_hit('k1',3,900,600) w`)).rows[0].w)).toBe(0)
    expect(Number((await q(`select throttle_hit('k1',3,900,600) w`)).rows[0].w)).toBe(600)
    const w = Number((await q(`select throttle_wait('k1') w`)).rows[0].w)
    expect(w).toBeGreaterThan(590); expect(w).toBeLessThanOrEqual(600)
    await q(`select throttle_clear('k1')`)
    expect(Number((await q(`select throttle_wait('k1') w`)).rows[0].w)).toBe(0)
  })
  it('an old window starts over', async () => {
    await q(`select throttle_hit('k2',2,900,600)`)
    await q(`update auth_throttle set window_start = now() - interval '2 hours' where key='k2'`)
    expect(Number((await q(`select throttle_hit('k2',2,900,600) w`)).rows[0].w)).toBe(0)
    expect(Number((await q(`select attempts a from auth_throttle where key='k2'`)).rows[0].a)).toBe(1)
  })
  it('cleanup removes stale rows only', async () => {
    await q(`insert into auth_throttle (key, attempts, window_start) values ('old', 1, now() - interval '3 days'), ('blocked', 9, now() - interval '3 days')`)
    await q(`update auth_throttle set blocked_until = now() + interval '5 minutes' where key='blocked'`)
    await q(`select throttle_cleanup()`)
    expect((await q(`select key from auth_throttle where key in ('old','blocked')`)).rows.map(r => r.key)).toEqual(['blocked'])
  })
  it('people and visitors cannot use it', async () => {
    const u = await newUser(c, 't@h.dev')
    await denied(c, () => asUser(c, u, async () => q(`select throttle_hit('x',1,1,1)`)), /permission denied/i)
    await denied(c, () => asUser(c, null, async () => q(`select throttle_wait('x')`)), /permission denied/i)
    await denied(c, () => asUser(c, u, async () => q(`select * from auth_throttle`)), /permission denied/i)
  })
})

describe('anonymous visitors', () => {
  it('cannot call the platform and membership functions at all', async () => {
    for (const f of ['activate_my_memberships()', 'am_i_platform_admin()', 'my_memberships()', 'list_support_admins()', 'platform_org_stats()'])
      await denied(c, () => asUser(c, null, async () => q(`select * from ${f}`)), /permission denied/i)
  })
  it('signed-in people still can', async () => {
    const u = await newUser(c, 'u@h.dev')
    expect((await asUser(c, u, async () => (await q('select am_i_platform_admin() a')).rows[0].a))).toBe(false)
    await asUser(c, u, async () => { await q('select activate_my_memberships()'); await q('select * from my_memberships()') })
  })
})
