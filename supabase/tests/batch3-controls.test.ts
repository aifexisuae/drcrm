import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from 'pg'
import { resetDatabase, connect, asUserCommit, newUser } from './helpers'
import { projectCostUsd, isDocumentPurpose } from '../../lib/ai/budget'
import { redactDocument } from '../../lib/ai/redact'

// A07, A08, A09 and A05 of the audit.
let c: Client
let org = '', user = '', cfg = ''
const q = (sql: string, p: unknown[] = []) => c.query(sql, p)

beforeAll(async () => {
  c = await resetDatabase()
  user = await newUser(c, 'admin@t.dev')
  const platform = await newUser(c, 'platform@t.dev')
  await q('insert into platform_admins (user_id) values ($1)', [platform])
  await asUserCommit(c, platform, async () => {
    org = (await q(`select platform_create_organization('Nemus','nemus','AE','AED') id`)).rows[0].id
  })
  cfg = (await q(`insert into ai_model_configs (org_id,label,tier,provider,model,priority) values ($1,'Paid','paid','openai','gpt-x',1) returning id`, [org])).rows[0].id
})
afterAll(async () => { await c.end() })

describe('A07: email outbox claim', () => {
  let nid = ''
  beforeAll(async () => {
    nid = (await q(`insert into notifications (org_id,user_id,type,title) values ($1,$2,'t','hello') returning id`, [org, user])).rows[0].id
    for (let i = 0; i < 6; i++) await q(`insert into notification_outbox (org_id,user_id,notification_id) values ($1,$2,$3)`, [org, user, nid])
  })
  it('two overlapping runs never receive the same job', async () => {
    const c2 = await connect()
    try {
      const [a, b] = await Promise.all([
        q('select * from claim_notification_outbox(4, 5, 300)'), c2.query('select * from claim_notification_outbox(4, 5, 300)'),
      ])
      const ids = [...a.rows, ...b.rows].map(r => r.id)
      expect(new Set(ids).size).toBe(ids.length); expect(ids.length).toBe(6)
    } finally { await c2.end() }
  })
  it('a claimed job is not offered again until its lease runs out', async () => {
    expect((await q('select * from claim_notification_outbox(10, 5, 300)')).rows.length).toBe(0)
    await q(`update notification_outbox set claimed_at = now() - interval '10 minutes'`)
    expect((await q('select * from claim_notification_outbox(10, 5, 300)')).rows.length).toBe(6)
  })
  it('jobs at the attempt limit are not claimed', async () => {
    await q(`update notification_outbox set claimed_at = null, attempts = 5`)
    expect((await q('select * from claim_notification_outbox(10, 5, 300)')).rows.length).toBe(0)
  })
})

describe('A08: AI budget reservation', () => {
  const reserve = (cl: Client, cap: number, projected: number) =>
    cl.query('select ai_reserve_paid($1,$2,$3,$4,$5,$6,$7,$8) id', [org, user, cfg, 'openai', 'gpt-x', 'test', cap, projected]).then(r => r.rows[0].id as string | null)
  it('parallel calls near the cap cannot overspend it', async () => {
    const clients = await Promise.all([0, 1, 2, 3, 4, 5].map(() => connect()))
    try {
      const got = await Promise.all(clients.map(cl => reserve(cl, 10, 4)))
      expect(got.filter(x => x !== null).length).toBe(2)   // 2 x 4 = 8 fits, a third would reach 12
    } finally { await Promise.all(clients.map(cl => cl.end())) }
  })
  it('a single call larger than what is left is refused', async () => {
    expect(await reserve(c, 10, 5)).toBeNull()
    expect(await reserve(c, 10, 2)).not.toBeNull()
  })
  it('reservations count toward this month paid cost, and settling to the real cost frees the difference', async () => {
    const used = async () => Number((await q('select cost_usd from ai_usage_this_month($1) where tier=$2', [org, 'paid'])).rows[0].cost_usd)
    expect(await used()).toBeCloseTo(10, 4)
    await q(`update ai_usage set status='ok', cost_usd=0.5, prompt_tokens=100, completion_tokens=50 where org_id=$1 and status='reserved'`, [org])
    expect(await used()).toBeCloseTo(1.5, 4)
  })
  it('a crashed call releases its reservation after ten minutes', async () => {
    await q(`update ai_usage set status='error', cost_usd=0 where org_id=$1`, [org])
    const id = await reserve(c, 10, 9)
    expect(id).not.toBeNull()
    expect(await reserve(c, 10, 5)).toBeNull()
    await q(`update ai_usage set created_at = now() - interval '11 minutes' where id=$1`, [id])
    expect(await reserve(c, 10, 5)).not.toBeNull()
  })
  it('projects a worst-case cost from the prompt and the longest reply', () => {
    expect(projectCostUsd([{ content: 'x'.repeat(3000) }], { input_cost_per_mtok: 1, output_cost_per_mtok: 2, max_output_tokens: 500 })).toBeCloseTo((1000 * 1 + 500 * 2) / 1e6, 8)
    expect(projectCostUsd([{ content: 'x'.repeat(3000) }], { input_cost_per_mtok: 1, output_cost_per_mtok: 2, max_output_tokens: 500 }, 100)).toBeCloseTo((1000 + 200) / 1e6, 8)
    expect(projectCostUsd([{ content: 'hello' }], {})).toBe(0)
  })
})

describe('A09: documents sent to AI', () => {
  it('knows which purposes carry documents, and the switch exists and defaults to on', async () => {
    expect(isDocumentPurpose('statement_pdf')).toBe(true); expect(isDocumentPurpose('assistant.ask')).toBe(false)
    await q(`insert into ai_settings (org_id) values ($1) on conflict do nothing`, [org])
    expect((await q('select allow_document_transfer from ai_settings where org_id=$1', [org])).rows[0].allow_document_transfer).toBe(true)
  })
  it('masks contact and tax identifiers but keeps what the reading needs', () => {
    const t = 'FM/410 04/11/2026 NIRMAL MEDICAL Ph: +971 50 123 4567 GSTIN 29ABCDE1234F1Z5 TRN: 100123456789012 mail a@b.com SLC-12 OINTMENT 30gm 6 0 107.14 642.84 DL No: KA-B1-12345'
    const r = redactDocument(t)
    for (const kept of ['FM/410', '04/11/2026', 'NIRMAL MEDICAL', 'SLC-12 OINTMENT 30gm', '6 0 107.14 642.84']) expect(r).toContain(kept)
    for (const gone of ['123 4567', '29ABCDE1234F1Z5', '100123456789012', 'a@b.com', 'KA-B1-12345']) expect(r).not.toContain(gone)
  })
  it('does not eat ordinary words that follow a label word', () => {
    expect(redactDocument('TIN MEDICAL STORES  PAN INDIA PHARMA  Contact Pharma Care 12 3 40.00')).toContain('TIN MEDICAL STORES  PAN INDIA PHARMA')
  })
})

describe('A05: one reporting currency per organisation', () => {
  it('can be changed while the organisation has no history, and not after', async () => {
    await q(`update organizations set reporting_currency='USD' where id=$1`, [org])
    await q(`update organizations set reporting_currency='AED' where id=$1`, [org])
    const dist = (await q(`insert into distributors (org_id,name) values ($1,'D') returning id`, [org])).rows[0].id
    await q(`insert into statement_files (org_id,distributor_id,filename,storage_path,sha256,period_start,period_end) values ($1,$2,'a.xlsx','p','h','2026-07-01','2026-07-31')`, [org, dist])
    const f = (await q('select id from statement_files where org_id=$1', [org])).rows[0].id
    await q(`insert into statement_lines (org_id,file_id,distributor_id,line_no,doc_type,invoice_ref,txn_date,pharmacy_name_raw,value,currency,dedupe_key) values ($1,$2,$3,1,'invoice','I1','2026-07-02','x',10,'AED','k1')`, [org, f, dist])
    await expect(q(`update organizations set reporting_currency='USD' where id=$1`, [org])).rejects.toThrow(/cannot be changed/)
    await q(`update organizations set name='Nemus Pharma' where id=$1`, [org])   // other changes are not affected
  })
})
