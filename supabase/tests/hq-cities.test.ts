import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { parseTable, templateCsv } from '../../lib/import/rows'
import { parseCsv } from '../../lib/statements/parse'
import { resetDatabase, newUser, asUser, asUserCommit, denied } from './helpers'

describe('HQ / City list (source)', () => {
  it('the HQ list upload template parses back and accepts HQ / City / Name headers', () => {
    const p = parseTable('hqs', parseCsv(templateCsv('hqs')))
    expect(p.errors).toEqual([]); expect(p.rows[0].v.name).toBe('Bengaluru')
    for (const h of ['HQ', 'HQ/City', 'City', 'Name']) expect(parseTable('hqs', [[h], ['Pune']]).rows[0].v.name, h).toBe('Pune')
  })
  it('doctor actions and import check the list; forms use a dropdown', () => {
    expect(readFileSync('app/o/[slug]/doctors/actions.ts', 'utf8')).toContain("from('hq_cities')")
    expect(readFileSync('lib/import/doctors-plan.ts', 'utf8')).toMatch(/is not in the HQ \/ Cities list/)
    expect(readFileSync('app/o/[slug]/doctors/page.tsx', 'utf8')).toMatch(/<select className="fld" name="hq"/)
    expect(readFileSync('app/o/[slug]/doctors/[id]/page.tsx', 'utf8')).toMatch(/<select className="fld" name="hq"/)
  })
})

describe('HQ / City list (database, migration 50)', () => {
  it('is additive, unique per organisation ignoring capitals, and private to each organisation', async () => {
    const sql = readFileSync('supabase/migrations/20260101000050_hq_cities.sql', 'utf8')
    expect(sql).not.toMatch(/drop\s|alter table public\.doctors|delete from/i)
    const c = await resetDatabase()
    try {
      const platform = await newUser(c, 'platform@hq.dev'), admin = await newUser(c, 'admin@hq.dev'), other = await newUser(c, 'other@hq.dev')
      await c.query('insert into platform_admins (user_id) values ($1)', [platform])
      let o1 = '', o2 = ''
      await asUserCommit(c, platform, async () => {
        o1 = (await c.query(`select platform_create_organization('One','one','IN','INR') id`)).rows[0].id
        o2 = (await c.query(`select platform_create_organization('Two','two','IN','INR') id`)).rows[0].id
        await c.query(`select platform_add_member($1,$2,'Org Admin')`, [o1, admin])
        await c.query(`select platform_add_member($1,$2,'Org Admin')`, [o2, other])
      })
      await asUserCommit(c, admin, async () => { await c.query('select activate_my_memberships()') })
      await asUserCommit(c, other, async () => { await c.query('select activate_my_memberships()') })
      await asUserCommit(c, admin, async () => { await c.query(`insert into hq_cities(org_id,name) values ($1,'Bengaluru')`, [o1]) })
      await denied(c, () => asUser(c, admin, async () => { await c.query(`insert into hq_cities(org_id,name) values ($1,'  bengaluru ')`, [o1]) }))
      await denied(c, () => asUser(c, other, async () => { await c.query(`insert into hq_cities(org_id,name) values ($1,'Pune')`, [o1]) }))
      const seen = await asUser(c, other, async () => (await c.query(`select count(*)::int n from hq_cities`)).rows[0].n)
      expect(seen).toBe(0)
      const mine = await asUser(c, admin, async () => (await c.query(`select count(*)::int n from hq_cities`)).rows[0].n)
      expect(mine).toBe(1)
    } finally { await c.end() }
  })
})
