import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { SPECS, templateCsv, type Kind } from '../../lib/import/rows'
import { checkFileMatchesKind, kindsInFileName, sampleRows } from '../../lib/import/guard'
import { parseCsv } from '../../lib/statements/parse'
import { resetDatabase, newUser, asUser, asUserCommit, denied } from './helpers'

const KINDS = Object.keys(SPECS) as Kind[]
// The user's real mistake: a doctors file uploaded while "HQ / Cities" was chosen.
const doctorsFile = [['Doctor code', 'Name', 'Specialty', 'Territory', 'HQ / City', 'Scheme', 'Country', 'MR name', 'Cleared till (month or date)', 'MR email', 'ASM email'], ['', 'Test Nish', 'Cardiology', 'Bagalkot', 'KUDAL', '10+2', 'AE', 'Ravi Kumar', '2026-09', 'a@b.com', 'c@d.com']]

describe('import guard: file must fit the chosen type', () => {
  it('blocks the real mistake: a doctors file chosen as HQ / Cities', () => {
    const g = checkFileMatchesKind('hqs', doctorsFile, 'doctors-templatecr.xlsx')
    expect(g.block).toMatch(/looks like Doctors.*you chose HQ \/ Cities.*Nothing was saved/)
  })
  it('blocks a doctors file chosen as distributors, chemists or products', () => {
    for (const k of ['distributors', 'pharmacies', 'products', 'mappings', 'chemistcodes'] as Kind[]) expect(checkFileMatchesKind(k, doctorsFile, 'x.xlsx').block, k).toBeTruthy()
  })
  it('every template passes for its own type (no false alarms) with its own file name', () => {
    for (const k of KINDS) {
      const name = `${k === 'pharmacies' ? 'chemists' : k === 'hqs' ? 'hq-cities' : k === 'chemistcodes' ? 'chemist-codes' : k}-template.csv`
      const g = checkFileMatchesKind(k, parseCsv(templateCsv(k)), name)
      expect(g.block, k).toBeUndefined(); expect(g.warnings, k).toEqual([])
    }
  })
  it('every template is blocked or warned when chosen as a different type', () => {
    for (const k of KINDS) for (const chosen of KINDS) {
      if (k === chosen) continue
      const name = `${k === 'pharmacies' ? 'chemists' : k === 'hqs' ? 'hq-cities' : k === 'chemistcodes' ? 'chemist-codes' : k}-template.csv`
      const g = checkFileMatchesKind(chosen, parseCsv(templateCsv(k)), name)
      expect(g.block || g.warnings.length, `${k} as ${chosen}`).toBeTruthy()
    }
  })
  it('a file name that points to another type only warns (needs a tick); a neutral name does not', () => {
    const hq = parseCsv(templateCsv('hqs'))
    expect(checkFileMatchesKind('hqs', hq, 'doctors-list.csv').warnings[0]).toMatch(/says Doctors.*chose HQ/)
    expect(checkFileMatchesKind('hqs', hq, 'list1.csv').warnings).toEqual([])
    expect(kindsInFileName('doctors-templatecr.xlsx')).toEqual(['doctors'])
    expect(kindsInFileName('Chemist codes Jan.xlsx')).toEqual(['chemistcodes'])
    expect(kindsInFileName('chemists.csv')).toEqual(expect.arrayContaining(['pharmacies']))
    expect(kindsInFileName('doctors-hq-bangalore.xlsx')).toEqual(expect.arrayContaining(['doctors', 'hqs']))
    expect(checkFileMatchesKind('doctors', doctorsFile, 'doctors-hq-bangalore.xlsx').warnings).toEqual([])
  })
  it('finds the header even when it is not on the first row', () => {
    expect(checkFileMatchesKind('hqs', [['Nemus', ''], [''], ...doctorsFile], 'a.xlsx').block).toBeTruthy()
  })
  it('sample shows the first rows and only the columns that have values', () => {
    const s = sampleRows('doctors', [{ v: { code: '', name: 'A', specialty: '', territory: 'T', hq: 'H' } }, { v: { code: '', name: 'B', specialty: '', territory: 'T', hq: 'H' } }])
    expect(s.cols).toEqual(['Name', 'Territory', 'HQ / City']); expect(s.rows).toEqual([['A', 'T', 'H'], ['B', 'T', 'H']])
  })
})

describe('import safety wiring (source)', () => {
  it('the server blocks a mismatch even in a real import and needs the tick for warnings', () => {
    const svc = readFileSync('lib/import/service.ts', 'utf8')
    expect(svc).toMatch(/if \(guard\.block\) return/)
    expect(svc).toMatch(/!dry && guard\.warnings\.length && !ack/)
    expect(readFileSync('app/o/[slug]/import/actions.ts', 'utf8')).toMatch(/fd\.get\('ack'\) === '1'/)
  })
  it('the form unlocks Import only after a matching check, then asks to confirm', () => {
    const f = readFileSync('app/o/[slug]/import/form.tsx', 'utf8')
    expect(f).toMatch(/checkedKey === key/); expect(f).toMatch(/aria-label="Confirm import"/)
    expect(f).toMatch(/disabled=\{pending \|\| !ready\}/)
    expect(f).not.toMatch(/name="mode" value="import" type="submit" disabled=\{pending\}>Import</)
  })
})

describe('import screen layout (source)', () => {
  it('uses type tiles that still submit the chosen type, a file box with the real file input, and keeps every safety rule', () => {
    const f = readFileSync('app/o/[slug]/import/form.tsx', 'utf8')
    expect(f).toMatch(/<input type="hidden" name="kind" value=\{kind\} \/>/)
    expect(f).toMatch(/role="radiogroup"/); expect(f).toMatch(/type="file" name="file"/)
    expect(f).toMatch(/disabled=\{pending \|\| !kind \|\| !fileKey\}/)
    expect(f).toMatch(/checkedKey === key/); expect(f).toMatch(/aria-label="Confirm import"/); expect(f).toMatch(/disabled=\{pending \|\| !ready\}/)
    // every type the page allows has a tile
    for (const k of ['distributors', 'hqs', 'doctors', 'pharmacies', 'chemistcodes', 'mappings', 'products']) expect(f, k).toContain(`k: '${k}'`)
    expect(readFileSync('app/globals.css', 'utf8')).toMatch(/\.imp-tile\.sel/)
  })
})

describe('import batches and undo (database, migration 51)', () => {
  it('is additive; undo removes only what the import created, refuses used records, once only, and is org-private', async () => {
    const sql = readFileSync('supabase/migrations/20260101000051_import_batches.sql', 'utf8')
    expect(sql).not.toMatch(/drop table|alter table public\.(doctors|hq_cities)/i)
    const c = await resetDatabase()
    try {
      const platform = await newUser(c, 'platform@ib.dev'), admin = await newUser(c, 'admin@ib.dev'), other = await newUser(c, 'other@ib.dev')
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
      // an older doctor that must survive, plus two new ones created by an "import"
      let keep = '', n1 = '', n2 = '', batch = '', hqKeep = '', hqNew = '', hqBatch = ''
      await asUserCommit(c, admin, async () => {
        keep = (await c.query(`insert into doctors (org_id,code,name,country,territory,hq) values ($1,'OLD1','Old','IN','Z','Pune') returning id`, [o1])).rows[0].id
        n1 = (await c.query(`insert into doctors (org_id,code,name,country,territory,hq) values ($1,'DR-1','New1','IN','Z','Pune') returning id`, [o1])).rows[0].id
        n2 = (await c.query(`insert into doctors (org_id,code,name,country,territory,hq) values ($1,'DR-2','New2','IN','Z','Pune') returning id`, [o1])).rows[0].id
        batch = (await c.query(`insert into import_batches (org_id,kind,file_name,created_ids) values ($1,'doctors','d.xlsx',$2) returning id`, [o1, [n1, n2]])).rows[0].id
        hqKeep = (await c.query(`insert into hq_cities (org_id,name) values ($1,'Pune') returning id`, [o1])).rows[0].id
        hqNew = (await c.query(`insert into hq_cities (org_id,name) values ($1,'Test Nish') returning id`, [o1])).rows[0].id
        hqBatch = (await c.query(`insert into import_batches (org_id,kind,file_name,created_ids) values ($1,'hqs','h.xlsx',$2) returning id`, [o1, [hqNew]])).rows[0].id
      })
      // another organisation cannot see or undo it
      expect(await asUser(c, other, async () => (await c.query('select count(*)::int n from import_batches')).rows[0].n)).toBe(0)
      await denied(c, () => asUser(c, other, async () => { await c.query('select undo_import_batch($1)', [batch]) }))
      // the new doctors carry an untouched default percentage (migration 52): undo removes it with them
      await c.query(`insert into commitments (org_id,doctor_id,percentage,start_date,version,status,note) select $1,id,30,'2000-01-01',1,'approved','Default rate (system)' from doctors where id = any($2)`, [o1, [n1, n2]])
      // undo the doctors batch
      await asUserCommit(c, admin, async () => { expect((await c.query('select undo_import_batch($1) n', [batch])).rows[0].n).toBe(2) })
      expect((await c.query('select id from commitments where doctor_id = any($1)', [[n1, n2]])).rowCount).toBe(0)
      expect((await c.query('select code from doctors where org_id=$1 order by code', [o1])).rows.map(r => r.code)).toEqual(['OLD1'])
      expect((await c.query('select id from doctors where id=$1', [keep])).rowCount).toBe(1)
      // a second undo is refused
      await denied(c, () => asUser(c, admin, async () => { await c.query('select undo_import_batch($1)', [batch]) }))
      // an HQ now used by a doctor cannot be undone
      await asUserCommit(c, admin, async () => { await c.query(`update doctors set hq='Test Nish' where id=$1`, [keep]) })
      await denied(c, () => asUser(c, admin, async () => { await c.query('select undo_import_batch($1)', [hqBatch]) }))
      expect((await c.query('select id from hq_cities where id=$1', [hqNew])).rowCount).toBe(1)
      // once unused, it can be undone, and the older HQ stays
      await asUserCommit(c, admin, async () => { await c.query(`update doctors set hq='Pune' where id=$1`, [keep]) })
      await asUserCommit(c, admin, async () => { expect((await c.query('select undo_import_batch($1) n', [hqBatch])).rows[0].n).toBe(1) })
      expect((await c.query('select name from hq_cities where org_id=$1', [o1])).rows.map(r => r.name)).toEqual(['Pune']); void hqKeep
    } finally { await c.end() }
  })
})
