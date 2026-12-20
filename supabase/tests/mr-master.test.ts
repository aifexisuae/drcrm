import { describe, it, expect } from 'vitest'
import { parseTable, templateCsv } from '../../lib/import/rows'
import { parseCsv } from '../../lib/statements/parse'
import { resetDatabase, asUserCommit, newUser } from './helpers'

describe('MR master (database)', () => {
  it('one code per MR, territories only from the list, no deletes, version and history', async () => {
    const c = await resetDatabase()
    try {
      const u = await newUser(c, 'p@mr.dev')
      await c.query('insert into platform_admins (user_id) values ($1)', [u])
      let o = ''
      await asUserCommit(c, u, async () => { o = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id })
      const m = (await c.query(`insert into mrs (org_id,code,name,joined_on) values ($1,'MR-0001','Ravi','2026-01-01') returning id,version`, [o])).rows[0]
      expect(m.version).toBe(1)
      await expect(c.query(`insert into mrs (org_id,code,name) values ($1,' mr-0001 ','Other')`, [o])).rejects.toThrow(/mrs_org_code/)
      await expect(c.query(`insert into mrs (org_id,code,name,joined_on,left_on) values ($1,'MR-9','X Y','2026-02-01','2026-01-01')`, [o])).rejects.toThrow()
      const t = (await c.query(`insert into territories (org_id,name) values ($1,'Indiranagar') returning id`, [o])).rows[0]
      await c.query(`insert into mr_territories (org_id,mr_id,territory_id,valid_from) values ($1,$2,$3,'2026-01-01')`, [o, m.id, t.id])
      await expect(c.query(`insert into mr_territories (org_id,mr_id,territory_id,valid_from) values ($1,$2,$3,'2026-01-01')`, [o, m.id, t.id])).rejects.toThrow()
      await expect(c.query(`insert into mr_territories (org_id,mr_id,territory_id,valid_from,valid_to) values ($1,$2,$3,'2026-03-01','2026-02-01')`, [o, m.id, t.id])).rejects.toThrow()
      await expect(c.query(`insert into mr_territories (org_id,mr_id,territory_id) values ($1,$2,gen_random_uuid())`, [o, m.id])).rejects.toThrow()
      await c.query(`update mrs set active=false where id=$1`, [m.id])
      expect((await c.query(`select version from mrs where id=$1`, [m.id])).rows[0].version).toBe(2)
      // the app role may never delete an MR
      const grants = (await c.query(`select privilege_type from information_schema.role_table_grants where table_name='mrs' and grantee='authenticated'`)).rows.map(r => r.privilege_type).sort()
      expect(grants).toEqual(['INSERT', 'SELECT', 'UPDATE'])
      const perms = (await c.query(`select key from permissions where key like 'mrs.%' order by key`)).rows.map(r => r.key)
      expect(perms).toEqual(['mrs.manage', 'mrs.view'])
    } finally { await c.end() }
  })
})

describe('MR import template', () => {
  it('has the five columns and parses its own example', () => {
    expect(templateCsv('mrs').split('\r\n')[0]).toMatch(/MR code.*MR name.*Territories.*Joining date.*Leaving date/)
    const p = parseTable('mrs', parseCsv(templateCsv('mrs')))
    expect(p.errors).toEqual([])
    expect(p.rows[0].v.territories).toBe('Indiranagar; Jayanagar')
  })
})
