// Pure parsing and validation for bulk imports. Database checks (existing codes, emails) happen in the server layer.
import { normalizeName } from '../forms'

export type Kind = 'doctors' | 'pharmacies' | 'mappings' | 'distributors' | 'products' | 'chemistcodes' | 'hqs' | 'territories' | 'mrs' | 'productmrs' | 'doctormrs' | 'mrtargets'
export const MAX_IMPORT_ROWS = 5000

/** legacy: still read when an old file has the column, but left out of the downloadable template and exports. */
type Spec = { columns: { key: string; label: string; required?: boolean; legacy?: boolean; synonyms: string[]; example: string }[] }

export const SPECS: Record<Kind, Spec> = {
  doctors: { columns: [
    { key: 'code', label: 'Doctor code (blank = new doctor; filled = update)', synonyms: ['doctor code', 'dr code', 'code'], example: '' },
    { key: 'name', label: 'Name', required: true, synonyms: ['name', 'doctor name', 'doctor'], example: 'Dr Layla Hassan' },
    { key: 'specialty', label: 'Specialty', synonyms: ['specialty', 'speciality'], example: 'Cardiology' },
    { key: 'territory', label: 'Area', required: true, synonyms: ['territory', 'area', 'region', 'place', 'town'], example: 'Bagalkot' },
    { key: 'hq', label: 'HQ / City', required: true, synonyms: ['hq/city', 'hq / city', 'hq', 'hq city', 'headquarters', 'headquarter', 'city'], example: 'Bengaluru' },
    { key: 'scheme', label: 'Scheme', synonyms: ['scheme', 'scheme (buy+free)'], example: '10+2' },
    { key: 'country', label: 'Country', synonyms: ['country', 'country code'], example: 'AE' },
    { key: 'mr_name', label: 'MR name', legacy: true, synonyms: ['mr name', 'mr code', 'medical representative', 'mr', 'representative', 'field staff'], example: 'Ravi Kumar' },
    { key: 'cleared_till', label: 'Cleared till (month or date)', synonyms: ['cleared till', 'cleared up to', 'cleared upto', 'settled till'], example: '2026-09' },
    { key: 'settlement_cycle', label: 'Settlement cycle (monthly or quarterly)', synonyms: ['settlement cycle', 'settlement', 'cycle', 'settlement frequency', 'payout cycle'], example: 'Monthly' },
    { key: 'mr_email', label: 'MR email', legacy: true, synonyms: ['mr email', 'mr login'], example: 'mr@company.com' },
    { key: 'asm_email', label: 'ASM email', synonyms: ['asm email', 'asm', 'asm login'], example: 'asm@company.com' },
  ] },
  hqs: { columns: [
    { key: 'name', label: 'HQ / City', required: true, synonyms: ['hq/city', 'hq / city', 'hq', 'hq city', 'city', 'name', 'headquarters', 'headquarter'], example: 'Bengaluru' },
  ] },
  territories: { columns: [
    { key: 'name', label: 'Area', required: true, synonyms: ['territory', 'territories', 'area', 'name'], example: 'Indiranagar' },
  ] },
  mrs: { columns: [
    { key: 'code', label: 'MR code (blank = new MR; filled = update)', synonyms: ['mr code', 'code'], example: '' },
    { key: 'name', label: 'MR name', required: true, synonyms: ['mr name', 'name', 'medical representative', 'representative'], example: 'Ravi Kumar' },
    { key: 'hqs', label: 'HQ / Cities (separate with ;)', synonyms: ['hq / cities', 'hq cities', 'hq / city', 'hqs', 'hq', 'cities', 'city'], example: 'Bengaluru; Mysuru' },
    { key: 'joined_on', label: 'Joining date', synonyms: ['joining date', 'joined', 'joined on', 'date of joining'], example: '2026-01-01' },
    { key: 'left_on', label: 'Leaving date', synonyms: ['leaving date', 'left', 'left on', 'date of leaving'], example: '' },
  ] },
  productmrs: { columns: [
    { key: 'product_code', label: 'Product code', required: true, synonyms: ['product code', 'product', 'sku', 'item code'], example: 'PR-0001' },
    { key: 'mr_code', label: 'MR code', required: true, synonyms: ['mr code', 'mr', 'representative'], example: 'MR-0001' },
    { key: 'valid_from', label: 'Valid from', required: true, synonyms: ['valid from', 'from', 'start date', 'start'], example: '2026-04-01' },
    { key: 'valid_to', label: 'Valid to (blank = no end)', synonyms: ['valid to', 'to', 'end date', 'end'], example: '' },
  ] },
  doctormrs: { columns: [
    { key: 'doctor_code', label: 'Doctor code', required: true, synonyms: ['doctor code', 'dr code', 'doctor'], example: 'DR-0001' },
    { key: 'mr_code', label: 'MR code', required: true, synonyms: ['mr code', 'mr', 'representative'], example: 'MR-0001' },
    { key: 'valid_from', label: 'Valid from', required: true, synonyms: ['valid from', 'from', 'start date', 'start'], example: '2026-04-01' },
    { key: 'valid_to', label: 'Valid to (blank = no end)', synonyms: ['valid to', 'to', 'end date', 'end'], example: '' },
  ] },
  mrtargets: { columns: [
    { key: 'mr_code', label: 'MR code', required: true, synonyms: ['mr code', 'mr', 'representative'], example: 'MR-0001' },
    { key: 'product_code', label: 'Product code', required: true, synonyms: ['product code', 'product', 'sku', 'item code'], example: 'PR-0001' },
    { key: 'month', label: 'Month', required: true, synonyms: ['month', 'period', 'target month'], example: '2026-04' },
    { key: 'target_value', label: 'Target value (blank if none)', synonyms: ['target value', 'value target', 'target amount', 'value'], example: '250000' },
    { key: 'target_qty', label: 'Target quantity (blank if none)', synonyms: ['target quantity', 'target qty', 'quantity target', 'qty', 'quantity'], example: '500' },
  ] },
  pharmacies: { columns: [
    { key: 'code', label: 'Code', synonyms: ['code', 'chemist code', 'pharmacy code'], example: 'PH-0001' },
    { key: 'registered_name', label: 'Registered name', required: true, synonyms: ['registered name', 'name', 'chemist name', 'pharmacy name', 'pharmacy'], example: 'Al Noor Chemist' },
    { key: 'trading_name', label: 'Trading name', synonyms: ['trading name', 'trade name'], example: 'Al Noor' },
    { key: 'address', label: 'Address', synonyms: ['address'], example: 'Street 4, Abu Dhabi' },
    { key: 'city', label: 'City / area', synonyms: ['city', 'area', 'town', 'location', 'place'], example: 'Jayanagar' },
    { key: 'tax_id_type', label: 'Tax ID type', synonyms: ['tax id type', 'tax type'], example: 'TRN' },
    { key: 'tax_id', label: 'Tax ID', synonyms: ['tax id', 'tax no', 'trn', 'gstin', 'vat'], example: '100123456700003' },
    { key: 'aliases', label: 'Aliases (separate with ;)', synonyms: ['aliases', 'alias', 'other names'], example: 'Alnoor Pharm; Al-Noor Chemist LLC' },
  ] },
  distributors: { columns: [
    { key: 'name', label: 'Name', required: true, synonyms: ['name', 'distributor name', 'distributor'], example: 'Gulf Med' },
    { key: 'country', label: 'Country', synonyms: ['country', 'country code'], example: 'IN' },
    { key: 'tax_id_type', label: 'Tax ID type', synonyms: ['tax id type', 'tax type'], example: 'GSTIN' },
    { key: 'tax_id', label: 'Tax ID', synonyms: ['tax id', 'tax no', 'trn', 'gstin', 'vat'], example: '' },
    { key: 'aliases', label: 'Aliases (separate with ;)', synonyms: ['aliases', 'alias', 'other names'], example: 'RSM Pharma Private Limited' },
  ] },
  products: { columns: [
    { key: 'code', label: 'Code', synonyms: ['code', 'product code', 'item code', 'sku'], example: 'PR-0001' },
    { key: 'name', label: 'Name', required: true, synonyms: ['name', 'product', 'product name', 'item', 'item name'], example: 'Alocerene Bar' },
    { key: 'pack', label: 'Pack', synonyms: ['pack', 'pack size', 'packing'], example: '100g' },
    { key: 'nrv', label: 'NRV (optional if the statement’s own value is used)', synonyms: ['nrv', 'net realisable value', 'net realizable value'], example: '132.79' },
    { key: 'ptr', label: 'PTR (optional if the statement’s own value is used)', synonyms: ['ptr', 'price to retailer'], example: '169.49' },
    { key: 'valid_from', label: 'Valid from', synonyms: ['valid from', 'from', 'effective from', 'effective date', 'start date'], example: '2026-10-01' },
    { key: 'aliases', label: 'Aliases (separate with ;)', synonyms: ['aliases', 'alias', 'other names'], example: 'Alocerene Bar-100 Gm' },
  ] },
  chemistcodes: { columns: [
    { key: 'distributor', label: 'Distributor', required: true, synonyms: ['distributor', 'distributor name', 'stockist'], example: 'Gulf Med' },
    { key: 'chemist_code', label: 'Chemist code', required: true, synonyms: ['chemist code', 'distributor chemist code', 'retailer code', 'code'], example: '104522' },
    { key: 'pharmacy_code', label: 'Chemist code', synonyms: ['chemist code', 'pharmacy code'], example: 'PH-0001' },
    { key: 'pharmacy_name', label: 'Chemist name (when no chemist code)', synonyms: ['chemist name', 'pharmacy name', 'chemist', 'name'], example: '' },
  ] },
  mappings: { columns: [
    { key: 'doctor_code', label: 'Doctor code', required: true, synonyms: ['doctor code', 'dr code', 'doctor'], example: 'DR-0001' },
    { key: 'pharmacy_code', label: 'Chemist code', synonyms: ['chemist code', 'pharmacy code', 'pharmacy'], example: 'PH-0001' },
    { key: 'distributor', label: 'Distributor (when using chemist code)', synonyms: ['distributor', 'distributor name', 'stockist'], example: '' },
    { key: 'chemist_code', label: 'Chemist code (when no chemist code)', synonyms: ['chemist code', 'distributor chemist code', 'retailer code'], example: '' },
    { key: 'product_code', label: 'Product code (only if the chemist is shared)', synonyms: ['product code', 'product', 'sku'], example: '' },
    { key: 'valid_from', label: 'Valid from', required: true, synonyms: ['valid from', 'from', 'start date', 'start'], example: '2026-07-01' },
    { key: 'note', label: 'Note', synonyms: ['note', 'remarks', 'comment'], example: '' },
  ] },
}

const h = (s: unknown) => normalizeName(String(s ?? ''))

export type RowErr = { row: number; message: string }
export type Parsed = { rows: { row: number; v: Record<string, string> }[]; errors: RowErr[]; fatal?: string }

/** Finds the header row (first row matching a required column), maps columns by name, returns trimmed string cells. */
export function parseTable(kind: Kind, table: unknown[][]): Parsed {
  const spec = SPECS[kind]
  const required = spec.columns.filter(c => c.required)
  let hi = -1
  for (let i = 0; i < Math.min(table.length, 15); i++) {
    const cells = (table[i] ?? []).map(h)
    if (required.every(c => c.synonyms.some(s => cells.includes(normalizeName(s))))) { hi = i; break }
  }
  if (hi < 0) return { rows: [], errors: [], fatal: `Could not find the header row. The file needs these columns: ${required.map(c => c.label).join(', ')}. Download the template to see them all.` }
  const header = (table[hi] ?? []).map(h)
  const idx: Record<string, number> = {}
  for (const c of spec.columns) {
    // A header may carry a hint after the name, e.g. "Aliases (separate with ;)", so also accept "<name> ...".
    const syn = c.synonyms.map(normalizeName)
    let i = header.findIndex(x => syn.includes(x))
    if (i < 0) i = header.findIndex(x => syn.some(y => x.startsWith(y + ' ')))
    if (i >= 0) idx[c.key] = i
  }
  const rows: Parsed['rows'] = []
  const errors: RowErr[] = []
  for (let r = hi + 1; r < table.length; r++) {
    const cells = table[r] ?? []
    if (cells.every(c => String(c ?? '').trim() === '')) continue
    if (rows.length >= MAX_IMPORT_ROWS) { errors.push({ row: r + 1, message: `Only the first ${MAX_IMPORT_ROWS} rows are imported at a time. Split the file.` }); break }
    const v: Record<string, string> = {}
    for (const c of spec.columns) {
      const raw = idx[c.key] === undefined ? '' : cells[idx[c.key]]
      v[c.key] = raw instanceof Date ? raw.toISOString().slice(0, 10) : String(raw ?? '').trim()
    }
    const missing = required.filter(c => !v[c.key])
    if (missing.length) { errors.push({ row: r + 1, message: `Missing ${missing.map(m => m.label).join(', ')}.` }); continue }
    rows.push({ row: r + 1, v })
  }
  return { rows, errors }
}

/** ISO (2026-07-01) or day/month/year (01/07/2026). Returns null when it is not a real date. */
export function parseDay(s: string): string | null {
  let y: number, m: number, d: number
  let x = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s.trim())
  if (x) { y = +x[1]; m = +x[2]; d = +x[3] }
  else if ((x = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s.trim()))) { d = +x[1]; m = +x[2]; y = +x[3] }
  else return null
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

const esc = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
export function templateCsv(kind: Kind): string {
  const cols = SPECS[kind].columns.filter(c => !c.legacy)
  return '﻿' + [cols.map(c => esc(c.label)).join(','), cols.map(c => esc(c.example)).join(',')].join('\r\n') + '\r\n'
}

/** Next free generated code like DR-0001, skipping any already taken. */
export function nextCodes(prefix: string, taken: Set<string>, count: number): string[] {
  const out: string[] = []
  let n = 1
  while (out.length < count) {
    const c = `${prefix}-${String(n).padStart(4, '0')}`
    if (!taken.has(c)) { out.push(c); taken.add(c) }
    n++
  }
  return out
}

/**
 * Running numbers (DR-0842, DR-0843 …): one past the highest number already used with this prefix, or one past the number of
 * records already held, whichever is higher. A number is never reused, even after a delete or an undo.
 */
export function runningCodes(prefix: string, taken: Iterable<string>, existingCount: number, count: number): string[] {
  const re = new RegExp(`^${prefix}-(\\d+)$`, 'i')
  const used = new Set<string>()
  let highest = 0
  for (const c of taken) { used.add(c.toUpperCase()); const m = re.exec(c); if (m) highest = Math.max(highest, Number(m[1])) }
  const out: string[] = []
  for (let n = Math.max(highest, existingCount) + 1; out.length < count; n++) {
    const c = `${prefix}-${String(n).padStart(4, '0')}`
    if (!used.has(c.toUpperCase())) out.push(c)
  }
  return out
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
/** "Cleared till" as the last day of a month (2026-09, 09/2026, Sep-2026) or an exact date. Returns null when it cannot be read. */
export function parseClearedTill(s: string): string | null {
  const t = s.trim()
  if (!t) return null
  let y: number, m: number
  let x = /^(\d{4})-(\d{1,2})$/.exec(t)
  if (x) { y = +x[1]; m = +x[2] }
  else if ((x = /^(\d{1,2})[/.-](\d{4})$/.exec(t))) { m = +x[1]; y = +x[2] }
  else if ((x = /^([A-Za-z]{3})[A-Za-z]*[\s-]+(\d{4})$/.exec(t))) { m = MONTHS.indexOf(x[1].toLowerCase()) + 1; y = +x[2] }
  else return parseDay(t)
  if (m < 1 || m > 12) return null
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return `${y}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}`
}
