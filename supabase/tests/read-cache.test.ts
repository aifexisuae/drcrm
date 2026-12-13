import { describe, it, expect } from 'vitest'
import { findCachedRead, saveCachedRead } from '@/lib/statements/readcache'

// A tiny in-memory stand-in for the table.
function fake() {
  const rows: Record<string, unknown>[] = []
  const admin = { from: () => ({
    upsert: async (r: Record<string, unknown>) => { rows.splice(0, rows.length, r); return { error: null } },
    select: () => { const f: Record<string, unknown> = {}; const q: any = { eq: (k: string, v: unknown) => { f[k] = v; return q }, maybeSingle: async () => ({ data: rows.find(r => Object.entries(f).every(([k, v]) => r[k] === v)) ?? null, error: null }) }; return q },
  }) }
  return admin
}
const k = { orgId: 'o', sha256: 'abc', distributorId: 'd', periodStart: '2026-11-01', periodEnd: '2026-11-30' }

describe('statement read cache', () => {
  it('returns what was saved for the same file, distributor and period only', async () => {
    const a = fake()
    expect(await findCachedRead(a, k)).toBeNull()
    await saveCachedRead(a, k, { kind: 'invoice', value_basis: 'ptr', csv: 'x,y', note: 'n', rows: 135 })
    expect((await findCachedRead(a, k))?.csv).toBe('x,y')
    expect(await findCachedRead(a, { ...k, periodEnd: '2026-12-31' })).toBeNull()
    expect(await findCachedRead(a, { ...k, sha256: 'zzz' })).toBeNull()
  })
  it('never throws and skips when the key is incomplete or the table is missing', async () => {
    const broken = { from: () => { throw new Error('no table') } }
    expect(await findCachedRead(broken, k)).toBeNull()
    await expect(saveCachedRead(broken, k, { kind: 'invoice', value_basis: null, csv: '', note: '', rows: 0 })).resolves.toBeUndefined()
    expect(await findCachedRead(fake(), { ...k, distributorId: null })).toBeNull()
  })
})
