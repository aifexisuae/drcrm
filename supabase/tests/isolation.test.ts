import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'

let c: Client
const U: Record<string, string> = {}
const O: Record<string, string> = {}
const role = async (org: string, name: string) => (await c.query('select id from roles where org_id=$1 and name=$2', [org, name])).rows[0].id as string

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'adminA', 'adminB', 'mrA', 'asmA', 'financeA', 'complianceA', 'viewerA', 'outsider'])
    U[n] = await newUser(c, `${n}@test.dev`)
  await c.query('insert into platform_admins (user_id) values ($1)', [U.platform])

  // Platform admin onboards two pharma companies through the RPC (the only supported path)
  await asUserCommit(c, U.platform, async () => {
    O.A = (await c.query(`select platform_create_organization('Nemus','nemus','AE','AED') id`)).rows[0].id
    O.B = (await c.query(`select platform_create_organization('Other Pharma','other-pharma','IN','INR') id`)).rows[0].id
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [O.A, U.adminA])
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [O.B, U.adminB])
  })
  await asUserCommit(c, U.adminA, async () => { await c.query('select activate_my_memberships()') })
  await asUserCommit(c, U.adminB, async () => { await c.query('select activate_my_memberships()') })

  // Admin A adds colleagues
  await asUserCommit(c, U.adminA, async () => {
    for (const [u, r] of [['mrA', 'Medical Representative'], ['asmA', 'Area Sales Manager'], ['financeA', 'Finance Manager'], ['complianceA', 'Compliance Officer'], ['viewerA', 'Viewer']]) {
      await c.query(`insert into memberships (org_id,user_id,role_id,status) values ($1,$2,$3,'active')`, [O.A, U[u], await role(O.A, r)])
    }
  })
  // Seed one doctor / pharmacy per org (superuser setup)
  for (const [k, cc] of [['A', 'AE'], ['B', 'IN']] as const) {
    await c.query(`insert into doctors (org_id, code, name, country, mr_user_id, asm_user_id) values ($1,'D1',$2,$3,$4,$5)`,
      [O[k], `Dr ${k}1`, cc, k === 'A' ? U.mrA : null, k === 'A' ? U.asmA : null])
    await c.query(`insert into doctors (org_id, code, name, country) values ($1,'D2',$2,$3)`, [O[k], `Dr ${k}2`, cc])
    await c.query(`insert into pharmacies (org_id, code, registered_name, country) values ($1,'P1',$2,$3)`, [O[k], `Pharmacy ${k}1`, cc])
  }
})
afterAll(async () => { await c.end() })

describe('tenant isolation', () => {
  it('a tenant only sees its own organisation and doctors', async () => {
    await asUser(c, U.adminA, async () => {
      expect((await c.query('select id from organizations')).rows.map(r => r.id)).toEqual([O.A])
      const d = await c.query('select name from doctors order by name')
      expect(d.rows.map(r => r.name)).toEqual(['Dr A1', 'Dr A2'])
    })
  })
  it('cannot read another tenant by id', async () => {
    await asUser(c, U.adminA, async () => {
      expect((await c.query('select * from doctors where org_id=$1', [O.B])).rowCount).toBe(0)
      expect((await c.query('select * from roles where org_id=$1', [O.B])).rowCount).toBe(0)
      expect((await c.query('select * from memberships where org_id=$1', [O.B])).rowCount).toBe(0)
    })
  })
  it('cannot insert into another tenant', async () => {
    await asUser(c, U.adminA, () => denied(c, async () =>
      c.query(`insert into doctors (org_id, code, name, country) values ($1,'X','Evil','IN')`, [O.B]), /row-level security/))
  })
  it('cannot move a row to another tenant', async () => {
    await asUser(c, U.adminA, async () => {
      await denied(c, async () => c.query(`update doctors set org_id=$1 where code='D1'`, [O.B]))
    })
  })
  it('composite foreign keys stop cross-tenant references even for the service role', async () => {
    const bPharm = (await c.query(`select id from pharmacies where org_id=$1`, [O.B])).rows[0].id
    const aDoc = (await c.query(`select id from doctors where org_id=$1 and code='D1'`, [O.A])).rows[0].id
    await denied(c, async () => c.query(`insert into doctor_pharmacy_map (org_id,doctor_id,pharmacy_id) values ($1,$2,$3)`, [O.A, aDoc, bPharm]), /foreign key/)
  })
  it('users outside any organisation see nothing', async () => {
    await asUser(c, U.outsider, async () => {
      expect((await c.query('select * from organizations')).rowCount).toBe(0)
      expect((await c.query('select * from doctors')).rowCount).toBe(0)
    })
  })
  it('anonymous sessions see nothing and cannot write', async () => {
    await asUser(c, null, async () => {
      await denied(c, async () => c.query('select * from doctors'), /permission denied/)
    })
  })
})

describe('platform super admin', () => {
  it('sees organisation structure but no business data', async () => {
    await asUser(c, U.platform, async () => {
      expect((await c.query('select id from organizations')).rowCount).toBe(2)
      expect((await c.query('select * from doctors')).rowCount).toBe(0)
      expect((await c.query('select * from audit_log')).rowCount).toBe(0)
      expect((await c.query('select * from platform_org_stats()')).rowCount).toBe(2)
    })
  })
  it('is refused without MFA (aal1)', async () => {
    await asUser(c, U.platform, async () => {
      await denied(c, async () => c.query(`select platform_create_organization('X','xx-co')`), /MFA required/)
    }, 'aal1')
  })
  it('a normal tenant admin cannot call platform functions', async () => {
    await asUser(c, U.adminA, async () => {
      await denied(c, async () => c.query(`select platform_create_organization('X','xx-co')`), /MFA required/)
      await denied(c, async () => c.query(`select * from platform_org_stats()`), /required/)
    })
  })
  it('can read tenant data only with a live tenant grant, read-only', async () => {
    await asUserCommit(c, U.adminA, async () => {
      // adminA has support.grant via Org Admin
      await c.query(`insert into support_access_grants (org_id, platform_admin_id, granted_by, reason, expires_at)
                     values ($1,$2,$3,'Investigate import issue', now() + interval '2 hours')`, [O.A, U.platform, U.adminA])
    })
    await asUser(c, U.platform, async () => {
      expect((await c.query('select * from doctors where org_id=$1', [O.A])).rowCount).toBe(2)
      expect((await c.query('select * from doctors where org_id=$1', [O.B])).rowCount).toBe(0)
      await denied(c, async () => c.query(`update doctors set name='hacked' where org_id=$1`, [O.A]).then(r => { if (!r.rowCount) throw new Error('0 rows') }))
      await denied(c, async () => c.query(`insert into doctors (org_id, code, name, country) values ($1,'Z','Z','AE')`, [O.A]), /row-level security/)
    })
    await asUserCommit(c, U.adminA, async () => { await c.query(`update support_access_grants set revoked_at = now() where org_id=$1`, [O.A]) })
    await asUser(c, U.platform, async () => {
      expect((await c.query('select * from doctors where org_id=$1', [O.A])).rowCount).toBe(0)
    })
  })
  it('grants are capped at 7 days', async () => {
    await asUser(c, U.adminA, () => denied(c, async () => c.query(
      `insert into support_access_grants (org_id, platform_admin_id, granted_by, reason, expires_at)
       values ($1,$2,$3,'long access please', now() + interval '30 days')`, [O.A, U.platform, U.adminA]), /check/))
  })
  it('suspending an organisation locks every member out immediately', async () => {
    await asUserCommit(c, U.platform, async () => { await c.query(`select platform_set_org_status($1,'suspended')`, [O.B]) })
    await asUser(c, U.adminB, async () => { expect((await c.query('select * from doctors')).rowCount).toBe(0) })
    await asUserCommit(c, U.platform, async () => { await c.query(`select platform_set_org_status($1,'active')`, [O.B]) })
    await asUser(c, U.adminB, async () => { expect((await c.query('select * from doctors')).rowCount).toBe(2) })
  })
})

describe('RBAC and role builder', () => {
  it('permissions gate reads: a role without doctors.view sees nothing', async () => {
    await asUserCommit(c, U.adminA, async () => {
      const rid = (await c.query(`insert into roles (org_id,name) values ($1,'Nobody') returning id`, [O.A])).rows[0].id
      await c.query(`insert into role_permissions (role_id, permission_key) values ($1,'dashboard.view')`, [rid])
      await c.query(`update memberships set role_id=$1 where user_id=$2 and org_id=$3`, [rid, U.viewerA, O.A])
    })
    await asUser(c, U.viewerA, async () => { expect((await c.query('select * from doctors')).rowCount).toBe(0) })
    await asUserCommit(c, U.adminA, async () => {
      await c.query(`update memberships set role_id=$1 where user_id=$2 and org_id=$3`, [await role(O.A, 'Viewer'), U.viewerA, O.A])
    })
    await asUser(c, U.viewerA, async () => { expect((await c.query('select * from doctors')).rowCount).toBe(2) })
  })
  it('viewer cannot write', async () => {
    await asUser(c, U.viewerA, () => denied(c, async () => c.query(`insert into doctors (org_id, code, name, country) values ($1,'Q','Q','AE')`, [O.A]), /row-level security/))
  })
  it('only roles.manage can create roles and custom roles are editable', async () => {
    await asUser(c, U.mrA, () => denied(c, async () => c.query(`insert into roles (org_id,name) values ($1,'Sneaky')`, [O.A]), /row-level security/))
    await asUserCommit(c, U.adminA, async () => {
      const rid = (await c.query(`insert into roles (org_id,name,description) values ($1,'Regional Head','custom') returning id`, [O.A])).rows[0].id
      await c.query(`insert into role_permissions (role_id, permission_key) values ($1,'doctors.view'),($1,'reports.export')`, [rid])
      expect((await c.query(`select count(*)::int n from role_permissions where role_id=$1`, [rid])).rows[0].n).toBe(2)
    })
  })
  it('system roles cannot be deleted or renamed; Org Admin keeps its admin powers', async () => {
    await asUser(c, U.adminA, async () => {
      await denied(c, async () => c.query(`delete from roles where org_id=$1 and name='Viewer'`, [O.A]), /cannot be deleted/)
    })
    await asUser(c, U.adminA, async () => {
      await denied(c, async () => c.query(`update roles set name='Renamed' where org_id=$1 and name='Viewer'`, [O.A]), /renamed/)
    })
    await asUser(c, U.adminA, async () => {
      await denied(c, async () => c.query(`delete from role_permissions where role_id=$1 and permission_key='roles.manage'`, [await role(O.A, 'Org Admin')]), /must keep/)
    })
  })
  it('the last Org Admin cannot be demoted or disabled', async () => {
    await asUser(c, U.adminA, async () => {
      await denied(c, async () => c.query(`update memberships set status='disabled' where user_id=$1`, [U.adminA]), /at least one Org Admin/)
    })
  })
  it('no privilege escalation: a user cannot grant a permission they lack', async () => {
    // give ASM users.manage + roles.manage but not audit.view
    await asUserCommit(c, U.adminA, async () => {
      const rid = (await c.query(`insert into roles (org_id,name) values ($1,'Delegated') returning id`, [O.A])).rows[0].id
      await c.query(`insert into role_permissions (role_id, permission_key) values ($1,'roles.manage'),($1,'roles.view'),($1,'users.manage'),($1,'users.view')`, [rid])
      await c.query(`update memberships set role_id=$1 where user_id=$2 and org_id=$3`, [rid, U.asmA, O.A])
    })
    await asUser(c, U.asmA, async () => {
      const rid = (await c.query(`insert into roles (org_id,name) values ($1,'Mine') returning id`, [O.A])).rows[0].id
      await denied(c, async () => c.query(`insert into role_permissions (role_id, permission_key) values ($1,'audit.view')`, [rid]), /do not hold/)
      await c.query(`insert into role_permissions (role_id, permission_key) values ($1,'users.view')`, [rid])  // held, allowed
    })
    await asUser(c, U.asmA, async () => {
      await denied(c, async () => c.query(`update memberships set role_id=$1 where user_id=$2 and org_id=$3`, [await role(O.A, 'Org Admin'), U.asmA, O.A]), /do not hold/)
    })
    await asUserCommit(c, U.adminA, async () => {
      await c.query(`update memberships set role_id=$1 where user_id=$2 and org_id=$3`, [await role(O.A, 'Area Sales Manager'), U.asmA, O.A])
    })
  })
  it('MR and ASM see only the doctors assigned to them; finance sees all', async () => {
    await asUser(c, U.mrA, async () => { expect((await c.query('select name from doctors')).rows.map(r => r.name)).toEqual(['Dr A1']) })
    await asUser(c, U.asmA, async () => { expect((await c.query('select name from doctors')).rows.map(r => r.name)).toEqual(['Dr A1']) })
    await asUser(c, U.financeA, async () => { expect((await c.query('select name from doctors')).rowCount).toBe(2) })
  })
  it('enforces the MFA policy when the organisation requires it', async () => {
    await asUser(c, U.adminA, async () => { expect((await c.query('select * from doctors')).rowCount).toBe(2) })
    await asUserCommit(c, U.platform, async () => {})   // no-op, keeps connection state clean
    await c.query(`update organizations set require_mfa=true where id=$1`, [O.A])
    await asUser(c, U.adminA, async () => { expect((await c.query('select * from doctors')).rowCount).toBe(0) }, 'aal1')
    await asUser(c, U.adminA, async () => { expect((await c.query('select * from doctors')).rowCount).toBe(2) }, 'aal2')
  })
  it('my_permissions reflects the role', async () => {
    await asUser(c, U.mrA, async () => {
      const p = (await c.query('select my_permissions($1) p', [O.A])).rows[0].p as string[]
      expect(p).toContain('settlements.verify_mr')
      expect(p).not.toContain('settlements.approve')
    })
  })
})

describe('audit log', () => {
  it('records changes with the acting user and cannot be edited or deleted', async () => {
    await asUserCommit(c, U.adminA, async () => { await c.query(`update organizations set name='Nemus Pharmaceuticals' where id=$1`, [O.A]) })
    await asUser(c, U.adminA, async () => {
      const r = await c.query(`select actor_id, action, entity from audit_log where entity='organizations' and action='update' order by id desc limit 1`)
      expect(r.rows[0]).toMatchObject({ actor_id: U.adminA, action: 'update', entity: 'organizations' })
      await denied(c, async () => c.query(`update audit_log set action='x'`), /permission denied|append-only/)
      await denied(c, async () => c.query(`delete from audit_log`), /permission denied|append-only/)
    })
    await denied(c, async () => c.query(`update audit_log set action='x'`), /append-only/)   // even for the table owner
    await denied(c, async () => c.query(`truncate audit_log`), /append-only/)
  })
  it('is tenant-scoped and only visible with audit.view', async () => {
    await asUser(c, U.adminA, async () => {
      const orgs = (await c.query(`select distinct org_id from audit_log`)).rows.map(r => r.org_id)
      expect(orgs).toEqual([O.A])
    })
    await asUser(c, U.mrA, async () => { expect((await c.query('select * from audit_log')).rowCount).toBe(0) })
  })
  it('hash chain verifies, and detects tampering', async () => {
    expect((await c.query(`select verify_audit_chain($1) bad`, [O.A])).rows[0].bad).toBeNull()
    await c.query(`alter table audit_log disable trigger audit_no_update`)
    await c.query(`update audit_log set details = '{"tampered":true}' where id = (select min(id) from audit_log where org_id=$1)`, [O.A])
    await c.query(`alter table audit_log enable trigger audit_no_update`)
    expect((await c.query(`select verify_audit_chain($1) bad`, [O.A])).rows[0].bad).not.toBeNull()
  })
})

describe('AI settings and secrets', () => {
  it('API key ciphertext is never readable by a client session', async () => {
    await c.query(`insert into ai_model_configs (org_id,label,tier,provider,model,api_key_encrypted) values ($1,'Paid','paid','anthropic','claude-sonnet-5-5','CIPHERTEXT')`, [O.A])
    await asUser(c, U.adminA, async () => {
      expect((await c.query('select label from ai_model_configs')).rowCount).toBe(1)
      await denied(c, async () => c.query('select api_key_encrypted from ai_model_configs'), /permission denied/)
      await denied(c, async () => c.query('select * from ai_model_configs'), /permission denied/)
      await denied(c, async () => c.query(`update ai_model_configs set api_key_encrypted='x'`), /permission denied/)
    })
  })
  it('only ai.manage can change models; other tenants see none', async () => {
    await asUser(c, U.mrA, async () => {
      expect((await c.query('select id from ai_model_configs')).rowCount).toBe(0)
      await denied(c, async () => c.query(`insert into ai_model_configs (org_id,label,tier,provider,model) values ($1,'x','free','openrouter','m')`, [O.A]), /row-level security/)
    })
    await asUser(c, U.adminB, async () => { expect((await c.query('select id from ai_model_configs')).rowCount).toBe(0) })
  })
  it('audit log never contains the key', async () => {
    await c.query(`update ai_model_configs set api_key_encrypted='ROTATED' where org_id=$1`, [O.A])
    const r = await c.query(`select details::text d from audit_log where entity='ai_model_configs' and org_id=$1`, [O.A])
    for (const row of r.rows) { expect(row.d).not.toContain('CIPHERTEXT'); expect(row.d).not.toContain('ROTATED') }
    expect(r.rows.some(x => x.d.includes('rotated'))).toBe(true)
  })
})

describe('notifications', () => {
  it('users only ever see their own notifications', async () => {
    await c.query(`select notify_user($1,$2,'system','For MR only')`, [O.A, U.mrA])
    await c.query(`select notify_user($1,$2,'system','For admin only')`, [O.A, U.adminA])
    await asUser(c, U.mrA, async () => { expect((await c.query('select title from notifications')).rows.map(r => r.title)).toEqual(['For MR only']) })
    await asUser(c, U.adminA, async () => { expect((await c.query('select title from notifications')).rows.map(r => r.title)).toEqual(['For admin only']) })
    await asUser(c, U.adminB, async () => { expect((await c.query('select title from notifications')).rowCount).toBe(0) })
  })
  it('clients cannot create notifications, and can only change read_at', async () => {
    await asUser(c, U.mrA, async () => {
      await denied(c, async () => c.query(`insert into notifications (org_id,user_id,type,title) values ($1,$2,'x','spam')`, [O.A, U.adminA]), /permission denied/)
      await denied(c, async () => c.query(`update notifications set title='changed'`), /permission denied/)
      await c.query(`update notifications set read_at=now()`)
    })
  })
  it('does not notify a non-member', async () => {
    const r = await c.query(`select notify_user($1,$2,'system','x') id`, [O.A, U.outsider])
    expect(r.rows[0].id).toBeNull()
  })
})
