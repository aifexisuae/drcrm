import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { SPECS, templateCsv } from '../../lib/import/rows'
import { resetDatabase, asUserCommit, newUser } from './helpers'

describe('Territory master', () => {
  it('has one name per organisation, a version number, and is only added, never replacing anything', async () => {
    const c = await resetDatabase()
    try {
      const u = await newUser(c, 'p@terr.dev')
      await c.query('insert into platform_admins (user_id) values ($1)', [u])
      let o = ''
      await asUserCommit(c, u, async () => { o = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id })
      const t = (await c.query(`insert into territories (org_id,name) values ($1,'Indiranagar') returning id,version`, [o])).rows[0]
      expect(t.version).toBe(1)
      await expect(c.query(`insert into territories (org_id,name) values ($1,' indiranagar ')`, [o])).rejects.toThrow(/territories_org_name/)
      await c.query(`update territories set active=false where id=$1`, [t.id])
      expect((await c.query(`select version from territories where id=$1`, [t.id])).rows[0].version).toBe(2)
      const stale = await c.query(`update territories set active=true where id=$1 and version=1`, [t.id])
      expect(stale.rowCount).toBe(0)
    } finally { await c.end() }
  })
  it('migration only adds, and copies existing doctor territories into the list', () => {
    const sql = readFileSync('supabase/migrations/20260101000063_territories.sql', 'utf8')
    expect(sql).toMatch(/create table public\.territories/)
    expect(sql).toMatch(/from public\.doctors/)
    expect(sql).not.toMatch(/drop\s+(table|column)|delete from|alter table public\.doctors/i)
  })
  it('has an import template with one Territory column', () => {
    expect(SPECS.territories.columns.map(c => c.key)).toEqual(['name'])
    expect(templateCsv('territories')).toMatch(/Territory/)
  })
})
