import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { Client } from 'pg'
import ExcelJS from 'exceljs'
import { randomUUID } from 'node:crypto'
import { resetDatabase, asUser, asUserCommit, denied, newUser } from './helpers'

vi.mock('server-only', () => ({}))
import { readTable } from '../../lib/statements/read'
import { autoMap, detectHeaderRow, extractLines, missingRequired } from '../../lib/statements/parse'
import { buildIndex, type Pharmacy } from '../../lib/statements/match'
import { buildRows } from '../../lib/statements/build'

// A real .xlsx goes through the same code the upload action uses, and the rows are written through the real
// row-level-security rules as a Sales Operations user.
let c: Client
const U: Record<string, string> = {}
let org = '', dist = '', fileId = ''
const role = async (name: string) => (await c.query('select id from roles where org_id=$1 and name=$2', [org, name])).rows[0].id as string

async function workbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Sales')
  ws.addRow(['Gulf Med Distribution LLC'])
  ws.addRow(['Sales statement Jul-Sep 2026'])
  ws.addRow([])
  ws.addRow(['Inv No', 'Inv Date', 'Party Name', 'GSTIN', 'Item Code', 'Qty', 'Net Amount', 'Voucher Type'])
  ws.addRow(['INV-1', new Date(Date.UTC(2026, 7, 5)), 'Al Noor Pharmacy', '29ABCDE1234F1Z5', 'P100', 10, 100000, 'Sales Invoice'])
  ws.addRow(['INV-2', new Date(Date.UTC(2026, 7, 6)), 'Corniche Chemists', null, 'P100', 3, 30000, 'Sales Invoice'])
  ws.addRow(['INV-3', new Date(Date.UTC(2026, 7, 7)), 'Totally Unknown Traders', null, 'P100', 1, 7000, 'Sales Invoice'])
  ws.addRow(['CN-1', new Date(Date.UTC(2026, 7, 9)), 'Al Noor Pharmacy', '29ABCDE1234F1Z5', 'P100', 1, 10000, 'Credit Note'])
  ws.addRow(['Total', null, null, null, null, null, 127000, null])
  return Buffer.from(await wb.xlsx.writeBuffer())
}

beforeAll(async () => {
  c = await resetDatabase()
  for (const n of ['platform', 'admin', 'salesops', 'viewer']) U[n] = await newUser(c, `${n}@st.dev`)
  await c.query('insert into platform_admins (user_id) values ($1)', [U.platform])
  await asUserCommit(c, U.platform, async () => {
    org = (await c.query(`select platform_create_organization('Nemus','nemus','IN','INR') id`)).rows[0].id
    await c.query(`select platform_add_member($1,$2,'Org Admin')`, [org, U.admin])
  })
  await asUserCommit(c, U.admin, async () => {
    await c.query('select activate_my_memberships()')
    for (const [u, r] of [['salesops', 'Sales Operations'], ['viewer', 'Viewer']])
      await c.query(`insert into memberships (org_id,user_id,role_id,status) values ($1,$2,$3,'active')`, [org, U[u], await role(r)])
  })
  dist = (await c.query(`insert into distributors (org_id,name) values ($1,'Gulf Med') returning id`, [org])).rows[0].id
  fileId = randomUUID()
  await asUserCommit(c, U.salesops, async () => {
    await c.query(`insert into statement_files (id,org_id,distributor_id,filename,storage_path,sha256,period_start,period_end) values ($1,$2,$3,'jul.xlsx','p','h1','2026-07-01','2026-09-30')`, [fileId, org, dist])
  })
})
afterAll(async () => { await c.end() })

describe('statement upload → extract → match → resolve', () => {
  const pharmacies: Pharmacy[] = []
  let built: ReturnType<typeof buildRows>

  it('reads a real .xlsx, finds the header under the title rows and maps the columns', async () => {
    const rows = await readTable(await workbook(), 'jul.xlsx')
    const h = detectHeaderRow(rows.map(r => r.map(String)))
    expect(h).toBe(3)
    const map = autoMap(rows[h].map(String))
    expect(missingRequired(map)).toEqual([])
    const ex = extractLines({ rows, headerIdx: h, map, dateOrder: 'dmy', distributorId: dist, periodStart: '2026-07-01', periodEnd: '2026-09-30' })
    expect({ issues: ex.issues, dups: ex.duplicates }).toEqual({ issues: [], dups: [] })
    expect(ex.lines.map(l => l.invoice_ref)).toEqual(['INV-1','INV-2','INV-3','CN-1'])
    expect(ex.lines).toHaveLength(4)                      // the "Total" row is not a line
    expect(ex.lines.reduce((s, l) => s + l.value, 0)).toBe(127000)
    expect(ex.lines.find(l => l.invoice_ref === 'CN-1')).toMatchObject({ doc_type: 'credit_note', value: -10000 })
    expect(ex.lines[0].txn_date).toBe('2026-08-05')

    const ph1 = (await c.query(`insert into pharmacies (org_id,code,registered_name,country,tax_id_type,tax_id) values ($1,'PH-1','Al Noor Pharmacy LLC','IN','GSTIN','29ABCDE1234F1Z5') returning id`, [org])).rows[0].id
    const ph2 = (await c.query(`insert into pharmacies (org_id,code,registered_name,country) values ($1,'PH-2','Corniche Chemist','IN') returning id`, [org])).rows[0].id
    pharmacies.push({ id: ph1, registered_name: 'Al Noor Pharmacy LLC', trading_name: null, tax_id: '29ABCDE1234F1Z5', active: true },
      { id: ph2, registered_name: 'Corniche Chemist', trading_name: null, tax_id: null, active: true })
    built = buildRows({ lines: ex.lines, idx: buildIndex(pharmacies, []), threshold: 85, orgId: org, currency: 'INR', file: { id: fileId, distributor_id: dist }, newId: randomUUID })
    expect(built.counts).toEqual({ matched: 3, exception: 0, floating: 1 })
    expect(built.lineRows.find(r => r.invoice_ref === 'INV-1')).toMatchObject({ match_method: 'fuzzy', pharmacy_id: ph1 })   // by name: the printed tax ID is not used
    expect(built.lineRows.find(r => r.invoice_ref === 'INV-2')).toMatchObject({ match_method: 'fuzzy' })
    // A chemist nothing resembles is a floating sale: no exception is raised and no doctor can be linked to it.
    expect(built.exceptions).toEqual([])
    expect(built.lineRows.find(r => r.match_status === 'floating')).toMatchObject({ pharmacy_id: null })
    built.exceptions.push({ org_id: org, line_id: built.lineRows[0].id, kind: 'low_confidence', suggested_pharmacy_id: null, confidence: 60, detail: 'test' })
  })

  it('a Sales Operations user can write the lines; a viewer cannot', async () => {
    const insert = (r: Record<string, unknown>) => c.query(
      `insert into statement_lines (id,org_id,file_id,distributor_id,line_no,doc_type,invoice_ref,line_ref,txn_date,pharmacy_name_raw,pharmacy_tax_id_raw,sku,quantity,value,currency,collected_value,dedupe_key,pharmacy_id,match_method,match_confidence,match_status)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
      ['id', 'org_id', 'file_id', 'distributor_id', 'line_no', 'doc_type', 'invoice_ref', 'line_ref', 'txn_date', 'pharmacy_name_raw', 'pharmacy_tax_id_raw', 'sku', 'quantity', 'value', 'currency', 'collected_value', 'dedupe_key', 'pharmacy_id', 'match_method', 'match_confidence', 'match_status'].map(k => r[k]))
    await asUser(c, U.viewer, () => denied(c, () => insert(built.lineRows[0]), /row-level security/))
    await asUserCommit(c, U.salesops, async () => { for (const r of built.lineRows) await insert(r) })
    expect((await c.query('select count(*)::int n from statement_lines where file_id=$1', [fileId])).rows[0].n).toBe(4)
    // exceptions are written by the server (service role), then a notification goes to people who can resolve them
    for (const e of built.exceptions) await c.query(`insert into match_exceptions (org_id,line_id,kind,suggested_pharmacy_id,confidence,detail) values ($1,$2,$3,$4,$5,$6)`, [e.org_id, e.line_id, e.kind, e.suggested_pharmacy_id, e.confidence, e.detail])
    expect((await c.query(`select count(*)::int n from notifications where type='exception.opened'`)).rows[0].n).toBeGreaterThan(0)
  })

  it('the same invoice line cannot be imported twice', async () => {
    const r = built.lineRows[0]
    await asUserCommit(c, U.salesops, () => denied(c, () => c.query(
      `insert into statement_lines (org_id,file_id,distributor_id,line_no,doc_type,invoice_ref,txn_date,pharmacy_name_raw,value,currency,dedupe_key) values ($1,$2,$3,99,'invoice','X',$4,'x',1,'INR',$5)`,
      [org, fileId, dist, '2026-08-05', r.dedupe_key]), /duplicate|unique/))
  })

  it('a Sales Operations user resolves the exception by assigning a pharmacy, and the line then counts as matched', async () => {
    const exId = (await c.query(`select id from match_exceptions where org_id=$1 and status='open'`, [org])).rows[0].id
    const lineId = (await c.query(`select line_id from match_exceptions where id=$1`, [exId])).rows[0].line_id
    await asUserCommit(c, U.salesops, async () => {
      const l = await c.query(`update statement_lines set pharmacy_id=$2, match_method='manual', match_status='matched', match_confidence=null where id=$1`, [lineId, pharmacies[1].id])
      expect(l.rowCount).toBe(1)
      const e = await c.query(`update match_exceptions set status='resolved', resolution='Mapped', resolved_by=$2, resolved_at=now() where id=$1`, [exId, U.salesops])
      expect(e.rowCount).toBe(1)
      await c.query(`insert into pharmacy_aliases (org_id,pharmacy_id,alias,normalized) values ($1,$2,'Totally Unknown Traders','totally unknown traders')`, [org, pharmacies[1].id])
    })
    const r = (await c.query(`select match_status, match_method from statement_lines where id=$1`, [lineId])).rows[0]
    expect(r).toEqual({ match_status: 'matched', match_method: 'manual' })
  })

  it('a viewer cannot resolve exceptions', async () => {
    const line = (await c.query(`select id from statement_lines where file_id=$1 limit 1`, [fileId])).rows[0].id
    await asUser(c, U.viewer, () => denied(c, () => c.query(`update statement_lines set match_status='excluded' where id=$1`, [line])))
  })
})
