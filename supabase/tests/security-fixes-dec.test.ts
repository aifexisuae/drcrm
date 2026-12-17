import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, denied, newUser } from './helpers'
import { checkEvidence } from '@/lib/evidence-type'

vi.mock('server-only', () => ({}))
let c: Client
beforeAll(async () => { c = await resetDatabase() })
afterAll(async () => { await c.end() })

describe('supporting documents: real type check', () => {
  const B = (s: string | number[]) => Buffer.from(s as never)
  it('accepts real files and picks the stored type itself', () => {
    expect(checkEvidence('a.pdf', B('%PDF-1.7\n...'))).toEqual({ ok: true, contentType: 'application/pdf' })
    expect(checkEvidence('a.PNG', B([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toEqual({ ok: true, contentType: 'image/png' })
    expect(checkEvidence('a.jpg', B([0xff, 0xd8, 0xff, 0xe0]))).toMatchObject({ ok: true, contentType: 'image/jpeg' })
    expect(checkEvidence('a.csv', B('a,b\n1,2\n'))).toEqual({ ok: true, contentType: 'text/csv' })
  })
  it('refuses web pages, scripts, images and programs', () => {
    for (const name of ['x.html', 'x.htm', 'x.svg', 'x.js', 'x.exe', 'x.txt', 'x', 'x.pdf.html']) {
      expect(checkEvidence(name, B('<html><script>alert(1)</script></html>')).ok).toBe(false)
    }
    expect(checkEvidence('x.pdf', B('<html>fake</html>')).ok).toBe(false)             // wrong content for the name
    expect(checkEvidence('x.png', B('<svg onload=alert(1)>')).ok).toBe(false)
    expect(checkEvidence('x.csv', B('<!DOCTYPE html><html>')).ok).toBe(false)         // a web page renamed .csv
    expect(checkEvidence('x.csv', B('<svg xmlns="http://www.w3.org/2000/svg"/>')).ok).toBe(false)
    expect(checkEvidence('x.csv', B([0x4d, 0x5a, 0, 0, 0])).ok).toBe(false)            // binary
    expect(checkEvidence('x.xlsx', B('not a zip')).ok).toBe(false)
  })
})

describe('approval helper functions need a sign-in', () => {
  it('anonymous callers are refused', async () => {
    const z = '00000000-0000-0000-0000-000000000001'
    await asUser(c, null, async () => {
      await denied(c, () => c.query(`select public.workflow_rule($1,'settlement',100)`, [z]), /permission denied/)
      await denied(c, () => c.query(`select * from public.workflow_entity('settlement',$1)`, [z]), /permission denied/)
      await denied(c, () => c.query(`select public.has_workflow_role($1,$1,$1)`, [z]), /permission denied/)
      await denied(c, () => c.query(`select public.workflow_applies($1,'settlement',$1)`, [z]), /permission denied/)
    })
  })
  it('signed-in users can still call them', async () => {
    const u = await newUser(c, 'wf@example.com')
    const z = '00000000-0000-0000-0000-000000000001'
    await asUser(c, u, async () => {
      await expect(c.query(`select public.has_workflow_role($1,$1,$1)`, [z])).resolves.toBeTruthy()
    })
  })
})

describe('dates: browser time on screen, India time on the server', () => {
  it('formats the same instant in IST whatever the server or browser zone is', async () => {
    const { fmtDateTime } = await import('@/components/LocalTime')
    const { when, today, APP_TZ } = await import('@/lib/format')
    expect(APP_TZ).toBe('Asia/Kolkata')
    expect(fmtDateTime('2026-12-12T23:30:00Z', 'Asia/Kolkata')).toBe('13 Dec 2026, 05:00')   // 23:30 UTC = 05:00 next morning in India
    expect(fmtDateTime('2026-12-12T23:30:00Z')).toMatch(/^1[23] Dec 2026, \d\d:\d\d$/)      // no zone given: the viewer's own
    expect(when('2026-12-12T23:30:00Z')).toBe('13 Dec 2026, 05:00')
    expect(fmtDateTime('2026-12-12T23:30:00Z', 'UTC')).toBe('12 Dec 2026, 23:30')
    expect(today()).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})
