import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resetDatabase, newUser, asUserCommit, denied } from './helpers'

describe('every new doctor starts at the default percentage', () => {
  it('30 percent, in force, written when a doctor is added by form or by bulk import', () => {
    const d = readFileSync('lib/commitments/default.ts', 'utf8')
    expect(d).toContain('DEFAULT_RATE_PCT = 30')
    expect(d).toContain("status: 'approved'")
    expect(readFileSync('app/o/[slug]/doctors/actions.ts', 'utf8')).toContain('addDefaultRates(org.id, [created!.id as string])')
    expect(readFileSync('lib/import/service.ts', 'utf8')).toContain('addDefaultRates(org.id, made.map(m => m.id))')
  })
  it('a doctor with a changed percentage is not removed by undo (database)', async () => {
    const c = await resetDatabase()
    try {
      const platform = await newUser(c, 'platform@dr.dev'), admin = await newUser(c, 'admin@dr.dev')
      await c.query('insert into platform_admins (user_id) values ($1)', [platform])
      let o = ''
      await asUserCommit(c, platform, async () => { o = (await c.query(`select platform_create_organization('One','one','IN','INR') id`)).rows[0].id; await c.query(`select platform_add_member($1,$2,'Org Admin')`, [o, admin]) })
      await asUserCommit(c, admin, async () => { await c.query('select activate_my_memberships()') })
      let d = '', batch = ''
      await asUserCommit(c, admin, async () => {
        d = (await c.query(`insert into doctors (org_id,code,name,country,territory,hq) values ($1,'DR-1','New1','IN','Z','Pune') returning id`, [o])).rows[0].id
        batch = (await c.query(`insert into import_batches (org_id,kind,file_name,created_ids) values ($1,'doctors','d.xlsx',$2) returning id`, [o, [d]])).rows[0].id
      })
      await c.query(`insert into commitments (org_id,doctor_id,percentage,start_date,version,status,note) values ($1,$2,30,'2000-01-01',1,'superseded','Default rate (system)'), ($1,$2,25,'2000-01-01',2,'approved',null)`, [o, d])
      await denied(c, () => asUserCommit(c, admin, async () => { await c.query('select undo_import_batch($1)', [batch]) }))
      expect((await c.query('select id from doctors where id=$1', [d])).rowCount).toBe(1)
    } finally { await c.end() }
  })
})
