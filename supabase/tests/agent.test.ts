import { describe, it, expect } from 'vitest'
import { cleanConfig, derivePeriod, globMatch, isDue, nextRunAt, nextStep, periodFromContent, periodFromFilename, pickRule, type RemoteItem, type Rule } from '../../lib/agent/rules'
import { isPublicAddress, resolvePublic } from '../../lib/agent/netguard'
import { CLASSIFY_SYSTEM, classifyPrompt, parseDistributor, parseProposal } from '../../lib/agent/classify'
import { buildMapping } from '../../lib/statements/mapping'

const rule = (o: Partial<Rule>): Rule => ({
  id: 'r', name: 'r', priority: 100, enabled: true, match_sender: null, match_subject: null, match_filename: null, match_folder: null,
  distributor_id: 'd1', kind: 'stock_sale', value_basis: 'statement', period_mode: 'from_content', autonomy: 'stage', allow_ai: false, ...o,
})
const item = (o: Partial<RemoteItem> = {}): RemoteItem => ({ externalId: 'x', filename: 'Stock-Sales_Statement.pdf', size: 100, receivedAt: '2026-11-04T09:15:00Z', sender: 'RSM Accounts <accounts@rsm.example>', subject: 'October stock and sale', folder: 'INBOX', ...o })

describe('patterns', () => {
  it('* is a wildcard, | separates alternatives, case does not matter, blank matches anything', () => {
    expect(globMatch('', 'anything')).toBe(true)
    expect(globMatch('*stock*sale*', 'Stock-Sales_Statement.pdf')).toBe(true)
    expect(globMatch('*.csv|*.xlsx', 'a.XLSX')).toBe(true)
    expect(globMatch('*.csv|*.xlsx', 'a.pdf')).toBe(false)
  })
  it('a pattern without * also matches as "contains"', () => {
    expect(globMatch('rsm', 'RSM Accounts <accounts@rsm.example>')).toBe(true)
    expect(globMatch('gulf', 'RSM Accounts')).toBe(false)
  })
  it('special characters in a pattern are taken literally', () => {
    expect(globMatch('a.b', 'axb')).toBe(false)
    expect(globMatch('(x)', 'foo (x) bar')).toBe(true)
  })
})

describe('choosing a rule', () => {
  it('the lowest order number among matching, enabled rules wins; every filled box must match', () => {
    const rules = [
      rule({ id: 'b', priority: 20, match_sender: 'rsm' }),
      rule({ id: 'a', priority: 10, match_sender: 'rsm', match_filename: '*.csv' }),
      rule({ id: 'off', priority: 1, enabled: false }),
    ]
    expect(pickRule(rules, item())?.id).toBe('b')                           // a needs .csv, the pdf does not match
    expect(pickRule(rules, item({ filename: 'x.csv' }))?.id).toBe('a')
    expect(pickRule(rules, item({ sender: 'someone@else.com' }))).toBeNull()
  })
  it('a rule with no boxes filled matches every file', () => { expect(pickRule([rule({})], item())?.id).toBe('r') })
})

describe('statement period', () => {
  it('reads the period a report prints about itself', () => {
    expect(periodFromContent('RSM PHARMA\nCompanywise Customerwise Report From date 01-Oct-26 to date 31-Oct-26\nItem')).toMatchObject({ start: '2026-10-01', end: '2026-10-31' })
    expect(periodFromContent('Statement Period: 01/09/2026 - 30/09/2026')).toMatchObject({ start: '2026-09-01', end: '2026-09-30' })
    expect(periodFromContent('from 2026-07-01 to 2026-07-31')).toMatchObject({ start: '2026-07-01', end: '2026-07-31' })
  })
  it('refuses impossible or reversed periods', () => {
    expect(periodFromContent('From 31-Oct-26 to 01-Oct-26')).toBeNull()
    expect(periodFromContent('From 31/02/2026 to 28/03/2026')).toBeNull()
    expect(periodFromContent('no dates here')).toBeNull()
  })
  it('reads a month named in the file name', () => {
    expect(periodFromFilename('RSM_2026-10_stock.xlsx')).toMatchObject({ start: '2026-10-01', end: '2026-10-31' })
    expect(periodFromFilename('stock Oct-26.pdf')).toMatchObject({ start: '2026-10-01', end: '2026-10-31' })
    expect(periodFromFilename('Feb 2024 sales.csv')).toMatchObject({ start: '2024-02-01', end: '2024-02-29' })
    expect(periodFromFilename('202611.csv')).toMatchObject({ start: '2026-11-01', end: '2026-11-30' })
    expect(periodFromFilename('statement.pdf')).toBeNull()
  })
  it('previous month, current month, and the new-year wrap', () => {
    expect(derivePeriod('previous_month', { filename: 'a', receivedAt: '2026-11-04T09:00:00Z' }).period).toMatchObject({ start: '2026-10-01', end: '2026-10-31' })
    expect(derivePeriod('previous_month', { filename: 'a', receivedAt: '2027-01-02T09:00:00Z' }).period).toMatchObject({ start: '2026-12-01', end: '2026-12-31' })
    expect(derivePeriod('current_month', { filename: 'a', receivedAt: '2026-11-04T09:00:00Z' }).period).toMatchObject({ start: '2026-11-01', end: '2026-11-30' })
  })
  it('explains why a period could not be worked out', () => {
    expect(derivePeriod('from_filename', { filename: 'statement.pdf', receivedAt: null }).why).toMatch(/file name/)
    const head = 'RSM PHARMA\nCompanywise Customerwise Report From date 01-Oct-26 to date 31-Oct-26\n'
    expect(derivePeriod('from_filename', { filename: 'NEMUS (6).pdf', receivedAt: null, text: head }).period).toMatchObject({ start: '2026-10-01', end: '2026-10-31' })
    expect(derivePeriod('from_content', { filename: 'Oct-2026.pdf', receivedAt: null, text: 'nothing here' }).period).toMatchObject({ start: '2026-10-01', end: '2026-10-31' })
    expect(derivePeriod('from_content', { filename: 'a', receivedAt: null, text: '' }).why).toMatch(/readable text/)
    expect(derivePeriod('from_content', { filename: 'a', receivedAt: null, text: 'nothing' }).why).toMatch(/does not print a period/)
  })
})

describe('autonomy and schedule', () => {
  it('stage stores only; read reads PDFs; extract does both and extracts tables directly', () => {
    expect(nextStep('stage', true)).toEqual([])
    expect(nextStep('read', true)).toEqual(['read'])
    expect(nextStep('read', false)).toEqual([])
    expect(nextStep('extract', true)).toEqual(['read', 'extract'])
    expect(nextStep('extract', false)).toEqual(['extract'])
  })
  it('a source is due when on and its next run has passed (or was never set)', () => {
    const now = new Date('2026-11-14T12:00:00Z')
    expect(isDue({ enabled: true, next_run_at: null }, now)).toBe(true)
    expect(isDue({ enabled: true, next_run_at: '2026-11-14T11:59:00Z' }, now)).toBe(true)
    expect(isDue({ enabled: true, next_run_at: '2026-11-14T12:01:00Z' }, now)).toBe(false)
    expect(isDue({ enabled: false, next_run_at: null }, now)).toBe(false)
    expect(nextRunAt(60, now)).toBe('2026-11-14T13:00:00.000Z')
  })
})

describe('source settings', () => {
  it('accepts a mailbox and fills the defaults', () => {
    const r = cleanConfig('imap', { host: 'imap.gmail.com', user: 'statements@x.com' })
    expect(r).toEqual({ ok: true, config: { host: 'imap.gmail.com', port: 993, user: 'statements@x.com', mailbox: 'INBOX', secure: true, lookback_days: 14, today_only: false, timezone: 'Asia/Kolkata', mark_seen: false, move_processed: '', move_review: '', month_folders: false } })
  })
  it('refuses private or local hosts, bad ports and missing users', () => {
    for (const host of ['localhost', '10.0.0.5', '169.254.169.254', '192.168.1.1', '127.0.0.1', 'db.internal', 'x y']) expect(cleanConfig('imap', { host, user: 'u' }).ok).toBe(false)
    expect(cleanConfig('sftp', { host: 'files.example.com', port: '70000', user: 'u' }).ok).toBe(false)
    expect(cleanConfig('sftp', { host: 'files.example.com', user: '' }).ok).toBe(false)
    expect(cleanConfig('sftp', { host: 'files.example.com', user: 'u', directory: '../etc' }).ok).toBe(false)
  })
  it('checks a Drive folder id', () => {
    expect(cleanConfig('gdrive', { folder_id: '1AbCdEfGhIjKlMnOpQr' }).ok).toBe(true)
    expect(cleanConfig('gdrive', { folder_id: 'short' }).ok).toBe(false)
  })
})

describe('network guard', () => {
  it('only public addresses pass', () => {
    for (const ip of ['8.8.8.8', '142.250.1.1', '2607:f8b0:4004:c07::71', '::ffff:808:808']) expect(isPublicAddress(ip)).toBe(true)
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:10.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '::ffff:c0a8:1', '64:ff9b::7f00:1', '2002:7f00:1::', 'not-an-ip']) expect(isPublicAddress(ip)).toBe(false)
    expect(isPublicAddress('172.32.0.1')).toBe(true)
  })
  it('a name is accepted only if every address it resolves to is public, and the checked address is the one returned', async () => {
    expect(await resolvePublic('mail.example.com', async () => [{ address: '93.184.216.34' }])).toBe('93.184.216.34')
    await expect(resolvePublic('evil.example.com', async () => [{ address: '93.184.216.34' }, { address: '10.0.0.7' }])).rejects.toThrow(/private/)
    await expect(resolvePublic('localhost', async () => [{ address: '8.8.8.8' }])).rejects.toThrow(/not allowed/)
    await expect(resolvePublic('1.2.3.4', async () => [])).resolves.toBe('1.2.3.4')
    await expect(resolvePublic('192.168.1.1', async () => [])).rejects.toThrow(/private/)
  })
})

describe('AI proposal', () => {
  const dists = [{ id: 'd1', name: 'RSM Pharma Pvt Ltd' }, { id: 'd2', name: 'Gulf Med' }]
  it('is kept only when the distributor is exactly one of the organisation’s', () => {
    expect(parseDistributor('ok {"distributor":"rsm pharma pvt ltd"}', dists)?.id).toBe('d1')
    expect(parseDistributor('{"distributor":"Unknown Co"}', dists)).toBeNull()
    expect(parseDistributor('{"distributor":null}', dists)).toBeNull()
    expect(parseProposal('{"distributor":"RSM Pharma Pvt Ltd","kind":"stock_sale"}', dists)).toEqual({ distributor_id: 'd1', distributor_name: 'RSM Pharma Pvt Ltd', kind: 'stock_sale' })
    expect(parseProposal('Sure! {"distributor":"rsm pharma pvt ltd","kind":"invoice"} done', dists)?.distributor_id).toBe('d1')
    expect(parseProposal('{"distributor":"Made Up Ltd","kind":"invoice"}', dists)).toBeNull()
    expect(parseProposal('{"distributor":null,"kind":null}', dists)).toBeNull()
    expect(parseProposal('{"distributor":"Gulf Med","kind":"quote"}', dists)).toBeNull()
    expect(parseProposal('no json', dists)).toBeNull()
  })
  it('asks for a distributor from a list and never for a period', () => {
    expect(CLASSIFY_SYSTEM).not.toMatch(/period/i)
    expect(classifyPrompt({ filename: 'a.pdf', distributors: dists, text: 'x'.repeat(5000) }).length).toBeLessThan(1900)
  })
})

describe('column mapping without a person', () => {
  it('reads an invoice file by recognised headings', () => {
    const rows = [['Distributor invoices'], ['Invoice No', 'Invoice Date', 'Customer Name', 'Amount'], ['INV1', '01/10/2026', 'Trust Chemist', '100']]
    const m = buildMapping({ stock: false, basis: 'ptr', rows, statementMap: null })
    expect(m.headerIdx).toBe(1)
    expect(m.missing).toEqual([])
  })
  it('lists what is missing instead of guessing', () => {
    const m = buildMapping({ stock: false, basis: 'ptr', rows: [['Invoice No', 'Customer Name'], ['1', 'x']], statementMap: null })
    expect(m.missing.length).toBeGreaterThan(0)
  })
  it('a stock and sale file with the printed value needs a value column', () => {
    const rows = [['Chemist', 'Product Code', 'Product', 'Sale Qty', 'Free Qty']]
    expect(buildMapping({ stock: true, basis: 'statement', rows, statementMap: null }).missing.length).toBe(1)
    expect(buildMapping({ stock: true, basis: 'ptr', rows, statementMap: null }).missing).toEqual([])
  })
  it('applies what the distributor confirmed last time', () => {
    const rows = [['Cust', 'Item', 'Sold', 'Bonus', 'Worth']]
    const saved = { ss: { headers: { pharmacy_name: 'Cust', product: 'Item', sale_qty: 'Sold', free_qty: 'Bonus', value: 'Worth' } } }
    const m = buildMapping({ stock: true, basis: 'statement', rows, statementMap: saved })
    expect(m.missing).toEqual([])
    expect(m.ssMap).toMatchObject({ pharmacy_name: 0, product: 1, sale_qty: 2, free_qty: 3, value: 4 })
  })
})
