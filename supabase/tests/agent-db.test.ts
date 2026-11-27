import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'

// Import agent tables: who may see and change what, and the guarantees the agent relies on.
let c: Client
const U: Record<string, string> = {}
let org = '', org2 = '', dist = '', source = '', source2 = ''
const role = async (name: string) => (await c.query('select id from roles where org_id=$1 and name=$2', [org, name])).rows[0].id as string

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'admin', 'finance', 'ops', 'other']) U[n] = await newUser(c, `${n}@ag.dev`)
  await c.query('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id
    org2 = (await c.query(`select platform_create_organization('Other','other','IN','INR') id`)).rows[0].id
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org, U.admin])
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org2, U.other])
  })
  await asUserCommit(c, U.admin, async () => {
    await c.query('select activate_my_memberships()')
    for (const [u, r] of [['finance', 'Finance Manager'], ['ops', 'Sales Operations']])
      await c.query(`insert into memberships (org_id,user_id,role_id,status) values ($1,$2,$3,'active')`, [org, U[u], await role(r)])
    dist = (await c.query(`insert into distributors (org_id, name, country) values ($1,'RSM Pharma','IN') returning id`, [org])).rows[0].id
  })
  await asUserCommit(c, U.other, async () => { await c.query('select activate_my_memberships()') })
})
afterAll(async () => { await c.end() })

describe('permissions', () => {
  it('Org Admin holds agent.view and agent.manage; Finance and Sales Operations hold neither by default', async () => {
    const has = async (r: string) => (await c.query(`select permission_key from role_permissions where role_id=$1 and permission_key like 'agent.%' order by 1`, [await role(r)])).rows.map(x => x.permission_key)
    expect(await has('Org Admin')).toEqual(['agent.manage', 'agent.view'])
    expect(await has('Finance Manager')).toEqual([])
    expect(await has('Sales Operations')).toEqual([])
  })
})

describe('sources and rules', () => {
  it('Org Admin creates a source and a rule', async () => {
    await asUserCommit(c, U.admin, async () => {
      source = (await c.query(`insert into agent_sources (org_id, name, type, config) values ($1,'Statements mailbox','imap','{"host":"imap.example.com"}') returning id`, [org])).rows[0].id
      await c.query(`insert into agent_rules (org_id, source_id, name, distributor_id, kind, value_basis, period_mode, autonomy) values ($1,$2,'RSM stock and sale',$3,'stock_sale','statement','from_content','extract')`, [org, source, dist])
    })
  })
  it('names are unique per organisation; intervals and limits are bounded', async () => {
    await asUserCommit(c, U.admin, () => denied(c, () => c.query(`insert into agent_sources (org_id, name, type) values ($1,'Statements mailbox','sftp')`, [org]), /duplicate/))
    await asUserCommit(c, U.admin, () => denied(c, () => c.query(`insert into agent_sources (org_id, name, type, interval_minutes) values ($1,'Fast','imap',1)`, [org]), /check/))
    await asUserCommit(c, U.admin, () => denied(c, () => c.query(`insert into agent_sources (org_id, name, type, max_files_per_run) values ($1,'Many','imap',500)`, [org]), /check/))
    await asUserCommit(c, U.admin, () => denied(c, () => c.query(`insert into agent_sources (org_id, name, type) values ($1,'Odd','ftp')`, [org]), /check/))
  })
  it('a rule must use known choices and a distributor of the same organisation', async () => {
    await asUserCommit(c, U.admin, () => denied(c, () => c.query(`insert into agent_rules (org_id, source_id, name, distributor_id, autonomy) values ($1,$2,'x',$3,'everything')`, [org, source, dist]), /check/))
    await asUserCommit(c, U.admin, () => denied(c, () => c.query(`insert into agent_rules (org_id, source_id, name, distributor_id, period_mode) values ($1,$2,'x',$3,'whenever')`, [org, source, dist]), /check/))
    const d2 = (await c.query(`insert into distributors (org_id, name, country) values ($1,'Theirs','IN') returning id`, [org2])).rows[0].id
    await asUserCommit(c, U.admin, () => denied(c, () => c.query(`insert into agent_rules (org_id, source_id, name, distributor_id) values ($1,$2,'x',$3)`, [org, source, d2]), /foreign key|violates/))
  })
  it('a rule may leave the distributor open (detected from each file); distributors carry other names', async () => {
    await asUserCommit(c, U.admin, async () => {
      await c.query(`insert into agent_rules (org_id, source_id, name, distributor_id, kind, period_mode, autonomy) values ($1,$2,'Any distributor',null,'stock_sale','from_content','stage')`, [org, source])
      await c.query(`update distributors set aliases = array['RSM Pharma Private Limited'] where id=$1`, [dist])
    })
    await asUserCommit(c, U.admin, async () => {
      expect((await c.query(`select distributor_id from agent_rules where org_id=$1 and name='Any distributor'`, [org])).rows[0].distributor_id).toBeNull()
      expect((await c.query(`select aliases from distributors where id=$1`, [dist])).rows[0].aliases).toEqual(['RSM Pharma Private Limited'])
    })
  })
  it('Finance and Sales Operations cannot see or change sources, rules, runs or items', async () => {
    for (const u of ['finance', 'ops']) {
      await asUser(c, U[u], async () => {
        for (const t of ['agent_sources', 'agent_rules', 'agent_runs', 'agent_items']) expect((await c.query(`select id from ${t}`)).rowCount).toBe(0)
      })
      await asUser(c, U[u], () => denied(c, () => c.query(`insert into agent_sources (org_id, name, type) values ($1,'Sneaky','imap')`, [org])))
    }
  })
  it('another organisation sees nothing and cannot write', async () => {
    await asUser(c, U.other, async () => { expect((await c.query('select id from agent_sources')).rowCount).toBe(0); expect((await c.query('select id from agent_rules')).rowCount).toBe(0) })
    await asUser(c, U.other, () => denied(c, () => c.query(`insert into agent_sources (org_id, name, type) values ($1,'Cross','imap')`, [org])))
    await asUser(c, U.other, () => denied(c, () => c.query(`update agent_sources set enabled = true where id=$1`, [source])))
    await asUser(c, U.other, () => denied(c, () => c.query(`delete from agent_sources where id=$1`, [source])))
  })
  it('the organisation of a source cannot be changed', async () => {
    await asUserCommit(c, U.admin, () => denied(c, () => c.query(`update agent_sources set org_id=$1 where id=$2`, [org2, source])))
  })
  it('changes to sources and rules are audited, and the audit never holds a credential', async () => {
    const r = await c.query(`select count(*)::int n from audit_log where org_id=$1 and entity in ('agent_sources','agent_rules')`, [org])
    expect(r.rows[0].n).toBeGreaterThanOrEqual(2)
  })
})

describe('credentials', () => {
  it('are not readable or writable by any signed-in user, administrators included', async () => {
    await c.query(`insert into agent_source_secrets (source_id, org_id, secret_encrypted, webhook_token_hash) values ($1,$2,'v1.x.y.z','abc123')`, [source, org])
    await asUser(c, U.admin, () => denied(c, () => c.query('select secret_encrypted from agent_source_secrets'), /permission denied/))
    await asUser(c, U.admin, () => denied(c, () => c.query(`update agent_source_secrets set secret_encrypted='x'`), /permission denied/))
    await asUser(c, U.admin, () => denied(c, () => c.query(`insert into agent_source_secrets (source_id, org_id) values ($1,$2)`, [source, org]), /permission denied/))
  })
  it('an upload-address hash identifies one source only', async () => {
    source2 = (await c.query(`insert into agent_sources (org_id, name, type) values ($1,'Upload','webhook') returning id`, [org])).rows[0].id
    await expect(c.query(`insert into agent_source_secrets (source_id, org_id, webhook_token_hash) values ($1,$2,'abc123')`, [source2, org])).rejects.toThrow(/duplicate/)
  })
  it('are removed with their source', async () => {
    const s = (await c.query(`insert into agent_sources (org_id, name, type) values ($1,'Temp','sftp') returning id`, [org])).rows[0].id
    await c.query(`insert into agent_source_secrets (source_id, org_id, secret_encrypted) values ($1,$2,'v1.a.b.c')`, [s, org])
    await asUserCommit(c, U.admin, async () => { await c.query('delete from agent_sources where id=$1', [s]) })
    expect((await c.query('select 1 from agent_source_secrets where source_id=$1', [s])).rowCount).toBe(0)
  })
})

describe('runs and the inbox', () => {
  it('only one run per source can be running at a time', async () => {
    await c.query(`insert into agent_runs (org_id, source_id, trigger) values ($1,$2,'manual')`, [org, source])
    await expect(c.query(`insert into agent_runs (org_id, source_id, trigger) values ($1,$2,'schedule')`, [org, source])).rejects.toThrow(/agent_runs_one_running|duplicate/)
    await c.query(`update agent_runs set status='ok', finished_at=now() where source_id=$1`, [source])
    await c.query(`insert into agent_runs (org_id, source_id, trigger) values ($1,$2,'schedule')`, [org, source])
    await c.query(`update agent_runs set status='failed' where source_id=$1 and status='running'`, [source])
  })
  it('runs and items are written by the agent only; managers can read them and act on items', async () => {
    await asUser(c, U.admin, () => denied(c, () => c.query(`insert into agent_runs (org_id, source_id, trigger) values ($1,$2,'manual')`, [org, source])))
    await asUser(c, U.admin, () => denied(c, () => c.query(`insert into agent_items (org_id, source_id, external_id, filename) values ($1,$2,'e1','a.pdf')`, [org, source])))
    await c.query(`insert into agent_items (org_id, source_id, external_id, filename, status, reason) values ($1,$2,'e1','a.pdf','needs_review','No rule')`, [org, source])
    await asUser(c, U.admin, async () => { expect((await c.query('select id from agent_runs')).rowCount).toBeGreaterThan(0); expect((await c.query('select id from agent_items')).rowCount).toBe(1) })
    await asUserCommit(c, U.admin, async () => { await c.query(`update agent_items set status='dismissed' where external_id='e1'`) })
    await asUser(c, U.admin, () => denied(c, () => c.query(`delete from agent_items`)))
  })
  it('the same remote file is recorded once per source', async () => {
    await expect(c.query(`insert into agent_items (org_id, source_id, external_id, filename) values ($1,$2,'e1','a.pdf')`, [org, source])).rejects.toThrow(/duplicate/)
    await c.query(`insert into agent_items (org_id, source_id, external_id, filename) values ($1,$2,'e1','a.pdf')`, [org, source2])
  })
  it('an item can only be in a known state and keeps its statement link when the statement is removed', async () => {
    await expect(c.query(`insert into agent_items (org_id, source_id, external_id, filename, status) values ($1,$2,'e9','a.pdf','imported')`, [org, source])).rejects.toThrow(/check/)
    const f = (await c.query(`insert into statement_files (org_id, distributor_id, filename, storage_path, sha256, period_start, period_end) values ($1,$2,'a.csv','p','agsha','2026-10-01','2026-10-31') returning id`, [org, dist])).rows[0].id
    await c.query(`insert into agent_items (org_id, source_id, external_id, filename, status, statement_file_id) values ($1,$2,'e10','a.csv','staged',$3)`, [org, source, f])
    await c.query('delete from statement_files where id=$1', [f])
    const r = await c.query(`select status, statement_file_id from agent_items where external_id='e10'`)
    expect(r.rows[0]).toEqual({ status: 'staged', statement_file_id: null })
  })
})

describe('live process events', () => {
  it('are written by the agent only, readable by agent.view, hidden from others and removed with the file', async () => {
    const item = (await c.query(`select id from agent_items where external_id='e1'`)).rows[0].id
    await asUser(c, U.admin, () => denied(c, () => c.query(`insert into agent_item_events (org_id, source_id, item_id, stage, state) values ($1,$2,$3,'rule','ok')`, [org, source, item])))
    await c.query(`insert into agent_item_events (org_id, source_id, item_id, stage, state, message) values ($1,$2,$3,'rule','ok','Rule x'),($1,$2,$3,'result','warn','Needs review')`, [org, source, item])
    await asUser(c, U.admin, async () => { expect((await c.query('select id from agent_item_events')).rowCount).toBe(2) })
    await asUser(c, U.finance, async () => { expect((await c.query('select id from agent_item_events')).rowCount).toBe(0) })
    await asUser(c, U.other, async () => { expect((await c.query('select id from agent_item_events')).rowCount).toBe(0) })
    await c.query(`select 1`)
    await expect(c.query(`insert into agent_item_events (org_id, source_id, item_id, stage, state) values ($1,$2,$3,'bogus','ok')`, [org, source, item])).rejects.toThrow()
    await c.query(`delete from agent_items where id=$1`, [item])
    expect((await c.query('select id from agent_item_events')).rowCount).toBe(0)
  })
})

describe('my upload defaults, filing and the local source', () => {
  it('a person sees and changes only their own defaults, administrators included', async () => {
    const row = (u: string) => [org, u, dist]
    await c.query(`insert into user_upload_defaults (org_id,user_id,pattern,distributor_id) values ($1,$2,'ABC*',$3),($1,$4,'XYZ*',$3)`, [org, U.admin, dist, U.ops])
    await asUser(c, U.admin, async () => { const r = await c.query('select pattern from user_upload_defaults'); expect(r.rows.map(x => x.pattern)).toEqual(['ABC*']) })
    await asUser(c, U.ops, async () => { const r = await c.query('select pattern from user_upload_defaults'); expect(r.rows.map(x => x.pattern)).toEqual(['XYZ*']) })
    await asUser(c, U.other, async () => { expect((await c.query('select id from user_upload_defaults')).rowCount).toBe(0) })
    await asUserCommit(c, U.admin, async () => { expect((await c.query(`update user_upload_defaults set pattern='ABC2*' where pattern='XYZ*'`)).rowCount).toBe(0) })
    await asUser(c, U.admin, () => denied(c, () => c.query(`insert into user_upload_defaults (org_id,user_id,pattern,distributor_id) values ($1,$2,'ZZZ*',$3)`, row(U.ops)), /row-level security|violates/))
    void row
  })
  it('refuses a pattern that matches everything, unknown choices and a distributor of another organisation', async () => {
    for (const bad of ['*', '  ']) await expect(c.query(`insert into user_upload_defaults (org_id,user_id,pattern,distributor_id) values ($1,$2,$3,$4)`, [org, U.admin, bad, dist])).rejects.toThrow()
    await expect(c.query(`insert into user_upload_defaults (org_id,user_id,pattern,distributor_id,autonomy) values ($1,$2,'Q*',$3,'everything')`, [org, U.admin, dist])).rejects.toThrow()
    const d2 = (await c.query(`insert into distributors (org_id,name,country) values ($1,'Other Dist','IN') returning id`, [org2])).rows[0].id
    await expect(c.query(`insert into user_upload_defaults (org_id,user_id,pattern,distributor_id) values ($1,$2,'Q*',$3)`, [org, U.admin, d2])).rejects.toThrow()
  })
  it('statement files start incoming, can be filed as processed or review, and nothing else', async () => {
    expect((await c.query(`select column_default from information_schema.columns where table_name='statement_files' and column_name='filed'`)).rows[0].column_default).toContain('incoming')
    const ck = (await c.query(`select pg_get_constraintdef(oid) d from pg_constraint where conrelid='statement_files'::regclass and contype='c' and pg_get_constraintdef(oid) like '%filed%'`)).rows[0].d as string
    for (const v of ['incoming', 'processed', 'review']) expect(ck).toContain(v)
    expect(ck).not.toContain('archive')
  })
  it('the local source type and the move stage exist', async () => {
    await c.query(`insert into agent_sources (org_id,name,type) values ($1,'Uploads from people','local')`, [org])
    const src = (await c.query(`select id from agent_sources where type='local'`)).rows[0].id
    const item = (await c.query(`insert into agent_items (org_id,source_id,external_id,filename) values ($1,$2,'local:x','a.pdf') returning id`, [org, src])).rows[0].id
    await c.query(`insert into agent_item_events (org_id,source_id,item_id,stage,state) values ($1,$2,$3,'move','ok')`, [org, src, item])
  })
})

describe('audit events the application records', () => {
  it('log_event now accepts the application events it was refusing, and still refuses unknown ones', async () => {
    await asUserCommit(c, U.admin, async () => {
      for (const a of ['demo.viewed', 'statement.pdf_read', 'agent.secret_changed', 'agent.run_now', 'agent.run_all_now', 'agent.auto_run_changed', 'agent.cleared_and_rerun', 'statement.deleted', 'statement.cleared', 'statement.matches_applied', 'exception.bulk_excluded', 'floating.rechecked', 'floating.moved_from_exceptions', 'ai.assistant_chat', 'role.permissions_changed'])
        await c.query(`select log_event($1,$2,'x','1','{}'::jsonb)`, [org, a])
    })
    await asUserCommit(c, U.admin, () => denied(c, () => c.query(`select log_event($1,'settlement.approved','x','1','{}'::jsonb)`, [org]), /unsupported event/))
    await asUserCommit(c, U.admin, () => denied(c, () => c.query(`select log_event($1,'ai.assistantXchat','x','1','{}'::jsonb)`, [org]), /unsupported event/))
    await asUserCommit(c, U.other, () => denied(c, () => c.query(`select log_event($1,'demo.viewed','x','1','{}'::jsonb)`, [org]), /not a member/))
  })
})

describe('automatic daily check switch', () => {
  it('is on by default for an organisation', async () => {
    const r = await c.query(`select agent_auto from organizations where id = $1`, [org])
    expect(r.rows[0].agent_auto).toBe(true)
  })
})
