import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase } from './helpers'

let c: Client
beforeAll(async () => { c = await resetDatabase() })
afterAll(async () => { await c.end() })

describe('permission catalogue wording', () => {
  it('says chemist, and keeps the permission keys', async () => {
    const bad = await c.query(`select key from permissions where module ~* 'pharmac' or label ~* 'pharmac' or description ~* 'pharmac'`)
    expect(bad.rows).toEqual([])
    const k = await c.query(`select module, label from permissions where key in ('pharmacies.view','pharmacies.manage','mappings.approve') order by key`)
    expect(k.rows.map(r => r.label)).toEqual(['Manage chemists', 'Approve chemist-doctor mappings', 'View chemists'].sort())
    expect(k.rows.every(r => r.module === 'Chemists')).toBe(true)
    expect((await c.query(`select 1 from permissions where key='pharmacies.view'`)).rowCount).toBe(1)
  })
})
