import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { expectedVersion, STALE } from '@/lib/master-version'
import { resetDatabase, asUserCommit, newUser } from './helpers'

describe('version number on master data (database)', () => {
  it('starts at 1, goes up only when something really changes, and cannot be set by hand', async () => {
    const c = await resetDatabase()
    try {
      const u = await newUser(c, 'p@mv.dev')
      await c.query('insert into platform_admins (user_id) values ($1)', [u])
      let o = ''
      await asUserCommit(c, u, async () => { o = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id })

      const d = (await c.query(`insert into doctors (org_id,code,name,country) values ($1,'D1','Dr A','IN') returning id,version`, [o])).rows[0]
      expect(d.version).toBe(1)

      await c.query(`update doctors set territory='North' where id=$1`, [d.id])
      expect((await c.query(`select version, updated_at from doctors where id=$1`, [d.id])).rows[0].version).toBe(2)

      await c.query(`update doctors set territory='North' where id=$1`, [d.id])                      // same value saved again
      expect((await c.query(`select version from doctors where id=$1`, [d.id])).rows[0].version).toBe(2)

      await c.query(`update doctors set territory='South', version=99 where id=$1`, [d.id])          // trying to set the number by hand
      expect((await c.query(`select version from doctors where id=$1`, [d.id])).rows[0].version).toBe(3)

      // a save that carries the old version matches no row, so it cannot overwrite the newer save
      const stale = await c.query(`update doctors set territory='East' where id=$1 and version=$2`, [d.id, 2])
      expect(stale.rowCount).toBe(0)
      const fresh = await c.query(`update doctors set territory='East' where id=$1 and version=$2`, [d.id, 3])
      expect(fresh.rowCount).toBe(1)
      expect((await c.query(`select territory, version from doctors where id=$1`, [d.id])).rows[0]).toMatchObject({ territory: 'East', version: 4 })

      // the other master tables carry the same columns and trigger
      for (const t of ['pharmacies', 'distributors', 'products', 'hq_cities', 'pharmacy_distributors']) {
        const r = await c.query(`select column_name from information_schema.columns where table_schema='public' and table_name=$1 and column_name in ('version','updated_at','updated_by')`, [t])
        expect(r.rowCount, t).toBe(3)
        const g = await c.query(`select 1 from pg_trigger where tgrelid=('public.'||$1)::regclass and tgname=$2`, [t, t + '_version_bump'])
        expect(g.rowCount, t).toBe(1)
      }
    } finally { await c.end() }
  })
})

describe('stale-save wiring', () => {
  it('reads the version a screen sends', () => {
    const f = (v: string | null) => { const fd = new FormData(); if (v !== null) fd.set('expected_version', v); return expectedVersion(fd) }
    expect(f('3')).toBe(3); expect(f(null)).toBeNull(); expect(f('0')).toBeNull(); expect(f('x')).toBeNull(); expect(f('2.5')).toBeNull()
    expect(STALE).toMatch(/changed by someone else/)
  })
  it('every master-data edit sends and checks the version', () => {
    const pairs: [string, string][] = [
      ['app/o/[slug]/doctors/actions.ts', 'whyNoRows(sb, \'doctors\''],
      ['app/o/[slug]/distributors/actions.ts', 'whyNoRows(sb, \'distributors\''],
      ['app/o/[slug]/products/actions.ts', 'whyNoRows(sb, \'products\''],
      ['app/o/[slug]/hq/actions.ts', 'whyNoRows(sb, \'hq_cities\''],
      ['app/o/[slug]/pharmacies/[id]/actions.ts', 'whyNoRows(sb, \'pharmacy_distributors\''],
    ]
    for (const [file, needle] of pairs) expect(readFileSync(file, 'utf8'), file).toContain(needle)
    for (const page of ['doctors/[id]', 'distributors/[id]', 'products/[id]', 'pharmacies/[id]', 'hq']) {
      expect(readFileSync(`app/o/[slug]/${page}/page.tsx`, 'utf8'), page).toContain('expected_version')
    }
  })
  it('the migration is additive', () => {
    const m = readFileSync('supabase/migrations/20260101000061_master_data_versions.sql', 'utf8')
    expect(m).not.toMatch(/drop table|drop column|delete from|truncate/i)
    expect(m).toContain('default 1')
  })
})
