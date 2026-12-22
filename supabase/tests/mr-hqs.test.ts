import { describe, it, expect } from 'vitest'
import { resetDatabase, asUserCommit, newUser } from './helpers'

describe('MR to HQ / City link (database)', () => {
  it('links from a date, only to a real HQ / City, one row per start date, version bumps, history lists it', async () => {
    const c = await resetDatabase()
    try {
      const u = await newUser(c, 'p@hq.dev')
      await c.query('insert into platform_admins (user_id) values ($1)', [u])
      let o = ''
      await asUserCommit(c, u, async () => { o = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id })
      const m = (await c.query(`insert into mrs (org_id,code,name) values ($1,'MR-1','Ravi') returning id`, [o])).rows[0]
      const h = (await c.query(`insert into hq_cities (org_id,name) values ($1,'Bengaluru') returning id`, [o])).rows[0]
      const l = (await c.query(`insert into mr_hqs (org_id,mr_id,hq_id,valid_from) values ($1,$2,$3,'2026-01-01') returning id,version`, [o, m.id, h.id])).rows[0]
      expect(l.version).toBe(1)
      await expect(c.query(`insert into mr_hqs (org_id,mr_id,hq_id,valid_from) values ($1,$2,$3,'2026-01-01')`, [o, m.id, h.id])).rejects.toThrow()
      await expect(c.query(`insert into mr_hqs (org_id,mr_id,hq_id,valid_from,valid_to) values ($1,$2,$3,'2026-03-01','2026-02-01')`, [o, m.id, h.id])).rejects.toThrow()
      await expect(c.query(`insert into mr_hqs (org_id,mr_id,hq_id) values ($1,$2,gen_random_uuid())`, [o, m.id])).rejects.toThrow()
      await c.query(`update mr_hqs set valid_to='2026-06-30' where id=$1`, [l.id])
      expect((await c.query(`select version from mr_hqs where id=$1`, [l.id])).rows[0].version).toBe(2)
      const hist = (await c.query(`select entity,action from audit_log where org_id=$1 and entity='mr_hqs' and details->'row'->>'mr_id'=$2`, [o, m.id])).rows
      expect(hist.length).toBeGreaterThan(0)
      const grants = (await c.query(`select privilege_type from information_schema.role_table_grants where table_name='mr_hqs' and grantee='authenticated'`)).rows.map(r => r.privilege_type).sort()
      expect(grants).toEqual(['INSERT', 'SELECT', 'UPDATE'])
    } finally { await c.end() }
  })
})
