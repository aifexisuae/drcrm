// A "layout profile" describes how one kind of distributor statement is laid out, in plain patterns. It is learned once (by the AI, or written by a person)
// and from then on the statement is read by this code alone: no AI, no cost, same result every month. A profile is only trusted when the rows it reads
// PROVE themselves: each chemist's lines must add up to the printed subtotal and all lines to the printed grand total. Nothing here guesses.
// Pure functions (no framework or database imports) so they can be unit tested.
import type { RsmRow } from './rsm'

export type Profile = {
  v: 1
  name: string
  /** Rows before the first one matching this are ignored (report titles). */
  start?: string
  /** Rows matching any of these are skipped (page headers, footers, column titles). */
  ignore: string[]
  /** A chemist heading, possibly printed over several rows (the rows are joined with a space). Named groups: name, code?, address?. Leave out for flat layouts. */
  chemist?: string
  /** One product line. Named groups: product, sale_qty, value, and product_code?, free_qty?; flat layouts also give chemist_name and chemist_code. */
  item: string
  /** A chemist's subtotal row. Named group: value. */
  subtotal?: string
  /** The grand total row. Named group: value (the amount the lines must add up to). */
  grand_total?: string
}

export type Proof = 'both' | 'subtotals' | 'grand_total' | 'source_text'
export type RunResult =
  | { ok: true; rows: RsmRow[]; chemists: number; total: number; proof: Proof; unproven: boolean }
  | { ok: false; reason: string; row?: number }

const MAX_PATTERN = 600
const MAX_ROW = 600
const r2 = (x: number) => Math.round(x * 100) / 100

/** Amounts as printed: 1,234.50  (1,234.50)  1234.50-  Returns null when the text is not an amount. */
export function parseAmount(s: string | undefined | null): number | null {
  if (s == null) return null
  let t = String(s).trim().replace(/[,\s]/g, '')
  if (!t) return null
  let neg = false
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1) }
  if (t.endsWith('-')) { neg = true; t = t.slice(0, -1) }
  if (t.startsWith('-')) { neg = !neg; t = t.slice(1) }
  if (!/^\d+(\.\d+)?$/.test(t)) return null
  const n = Number(t)
  return neg ? -n : n
}

/** A pattern from a model or a person is compiled defensively: bounded length, no nested repetition that can make matching run away. */
export function compilePattern(src: string, label: string): RegExp {
  if (typeof src !== 'string' || !src.trim()) throw new Error(`${label}: the pattern is empty`)
  if (src.length > MAX_PATTERN) throw new Error(`${label}: the pattern is too long`)
  if (/\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/.test(src)) throw new Error(`${label}: nested repetition is not allowed`)
  try { return new RegExp(src, 'i') } catch (e) { throw new Error(`${label}: ${(e as Error).message}`) }
}

export function validateProfile(p: unknown): { ok: true; profile: Profile } | { ok: false; reason: string } {
  const o = p as Partial<Profile> | null
  if (!o || typeof o !== 'object') return { ok: false, reason: 'the profile is not an object' }
  if (typeof o.item !== 'string') return { ok: false, reason: 'the profile has no item pattern' }
  const ignore = Array.isArray(o.ignore) ? o.ignore.filter(x => typeof x === 'string') : []
  const prof: Profile = {
    v: 1, name: String(o.name ?? 'Statement layout').slice(0, 80), ignore,
    ...(o.start ? { start: String(o.start) } : {}), ...(o.chemist ? { chemist: String(o.chemist) } : {}), item: o.item,
    ...(o.subtotal ? { subtotal: String(o.subtotal) } : {}), ...(o.grand_total ? { grand_total: String(o.grand_total) } : {}),
  }
  try {
    if (prof.start) compilePattern(prof.start, 'start')
    prof.ignore.forEach((s, i) => compilePattern(s, `ignore ${i + 1}`))
    if (prof.chemist) compilePattern(prof.chemist, 'chemist')
    const it = compilePattern(prof.item, 'item')
    if (prof.subtotal) compilePattern(prof.subtotal, 'subtotal')
    if (prof.grand_total) compilePattern(prof.grand_total, 'grand_total')
    const names = (src: string) => [...src.matchAll(/\(\?<([A-Za-z_]\w*)>/g)].map(m => m[1])
    const g = names(it.source)
    for (const need of ['product', 'sale_qty', 'value']) if (!g.includes(need)) return { ok: false, reason: `the item pattern has no group named ${need}` }
    if (!prof.chemist && !(g.includes('chemist_name') && g.includes('chemist_code'))) return { ok: false, reason: 'without a chemist pattern the item pattern must give chemist_name and chemist_code' }
    if (prof.chemist && !names(prof.chemist).includes('name')) return { ok: false, reason: 'the chemist pattern has no group named name' }
    if (prof.subtotal && !names(prof.subtotal).includes('value')) return { ok: false, reason: 'the subtotal pattern has no group named value' }
    if (prof.grand_total && !names(prof.grand_total).includes('value')) return { ok: false, reason: 'the grand_total pattern has no group named value' }
  } catch (e) { return { ok: false, reason: (e as Error).message } }
  return { ok: true, profile: prof }
}

const clean = (s: string | undefined) => (s ?? '').replace(/\s*\|\s*/g, ' ').replace(/\s+/g, ' ').trim()

/** Reads every row with the profile and proves the result. Any row the profile does not account for stops the read: nothing is dropped silently. */
export function runProfile(rows: string[], profile: Profile): RunResult {
  const v = validateProfile(profile)
  if (!v.ok) return { ok: false, reason: v.reason }
  const p = v.profile
  const reStart = p.start ? compilePattern(p.start, 'start') : null
  const reIgnore = p.ignore.map((s, i) => compilePattern(s, `ignore ${i + 1}`))
  const reChem = p.chemist ? compilePattern(p.chemist, 'chemist') : null
  const reItem = compilePattern(p.item, 'item')
  const reSub = p.subtotal ? compilePattern(p.subtotal, 'subtotal') : null
  const reGrand = p.grand_total ? compilePattern(p.grand_total, 'grand_total') : null

  const out: RsmRow[] = []
  let started = !reStart
  let pending: { text: string; n: number }[] = []
  let cur: { name: string; code: string; sum: number; n: number; subtotalSeen: boolean } | null = null
  let grand: number | null = null
  let chemists = 0
  let subtotalsChecked = 0

  const closeChemist = (row: number): string | null => {
    if (!cur || cur.n === 0) return null
    if (reSub && !cur.subtotalSeen) return `chemist ${cur.name} has no subtotal (row ${row})`
    chemists++
    return null
  }

  for (let i = 0; i < rows.length; i++) {
    const n = i + 1
    const raw = rows[i]
    if (!raw || !raw.trim()) continue
    if (raw.length > MAX_ROW) return { ok: false, reason: `row ${n} is unusually long and was not read`, row: n }
    if (!started) { if (reStart!.test(raw)) { started = true; continue } else continue }
    if (reIgnore.some(re => re.test(raw))) continue
    if (reGrand) {
      const g = reGrand.exec(raw)
      if (g?.groups?.value !== undefined) {
        const val = parseAmount(g.groups.value)
        if (val == null) return { ok: false, reason: `the grand total on row ${n} is not an amount`, row: n }
        grand = val; continue
      }
    }
    const it = reItem.exec(raw)
    if (it?.groups) {
      const gr = it.groups
      const value = parseAmount(gr.value); const qty = parseAmount(gr.sale_qty); const free = gr.free_qty !== undefined ? parseAmount(gr.free_qty) : 0
      if (value == null || qty == null || free == null) return { ok: false, reason: `row ${n} matched the item pattern but a number could not be read: ${raw.slice(0, 80)}`, row: n }
      if (pending.length) return { ok: false, reason: `row ${n - 1} is not part of any pattern: ${pending[0].text.slice(0, 80)}`, row: pending[0].n }
      let chemName: string; let chemCode: string
      if (reChem) {
        if (!cur) return { ok: false, reason: `product line on row ${n} has no chemist heading above it: ${raw.slice(0, 80)}`, row: n }
        chemName = cur.name; chemCode = cur.code
      } else {
        chemName = clean(gr.chemist_name); chemCode = clean(gr.chemist_code)
        if (!cur || cur.code !== chemCode || cur.name !== chemName) {
          const bad = closeChemist(n); if (bad) return { ok: false, reason: bad, row: n }
          cur = { name: chemName, code: chemCode, sum: 0, n: 0, subtotalSeen: false }
        }
      }
      if (!cur) return { ok: false, reason: `product line on row ${n} has no chemist`, row: n }
      out.push({ chemist: chemName, chemist_code: chemCode, product_code: clean(gr.product_code), product: clean(gr.product), sale_qty: qty, free_qty: free, value })
      cur.sum += value; cur.n++
      continue
    }
    if (reSub) {
      const s = reSub.exec(raw)
      if (s?.groups?.value !== undefined) {
        const val = parseAmount(s.groups.value)
        if (val == null) return { ok: false, reason: `the subtotal on row ${n} is not an amount`, row: n }
        if (!cur || cur.n === 0) return { ok: false, reason: `a subtotal on row ${n} has no product lines above it`, row: n }
        if (Math.abs(r2(cur.sum) - val) > 0.005) return { ok: false, reason: `subtotal for ${cur.name} is ${val.toFixed(2)} but its lines add to ${r2(cur.sum).toFixed(2)} (row ${n})`, row: n }
        cur.subtotalSeen = true; subtotalsChecked++
        // the chemist is finished: a later heading for the same chemist (page break) starts a fresh block
        chemists++; cur = null; pending = []
        continue
      }
    }
    if (reChem) {
      pending.push({ text: raw, n })
      const joined = pending.map(x => x.text).join(' ')
      const m = reChem.exec(joined)
      if (m?.groups?.name !== undefined && clean(m.groups.name)) {
        const name = clean([m.groups.name, m.groups.address].filter(Boolean).join(' '))
        const code = clean(m.groups.code)
        if (cur && cur.n > 0 && (cur.code ? cur.code === code : cur.name === name)) { pending = []; continue } // heading reprinted after a page break
        const bad = closeChemist(n); if (bad) return { ok: false, reason: bad, row: n }
        cur = { name, code, sum: 0, n: 0, subtotalSeen: false }
        pending = []
        continue
      }
      if (pending.length > 4) return { ok: false, reason: `row ${pending[0].n} is not part of any pattern: ${pending[0].text.slice(0, 80)}`, row: pending[0].n }
      continue
    }
    return { ok: false, reason: `row ${n} is not part of any pattern: ${raw.slice(0, 80)}`, row: n }
  }
  if (pending.length) return { ok: false, reason: `row ${pending[0].n} is not part of any pattern: ${pending[0].text.slice(0, 80)}`, row: pending[0].n }
  { const bad = closeChemist(rows.length); if (bad && cur) return { ok: false, reason: bad } }
  if (!out.length) return { ok: false, reason: 'no product lines were found' }

  const total = r2(out.reduce((a, r) => a + r.value, 0))
  if (reGrand && grand === null) return { ok: false, reason: 'the grand total row was not found' }
  if (grand !== null && Math.abs(total - grand) > 0.005) return { ok: false, reason: `lines add to ${total.toFixed(2)} but the printed total is ${grand.toFixed(2)}` }
  if (reSub && subtotalsChecked === 0) return { ok: false, reason: 'no subtotal row was found' }
  const proof: Proof = reSub && grand !== null ? 'both' : reSub ? 'subtotals' : grand !== null ? 'grand_total' : 'source_text'
  if (proof === 'source_text') {
    const src = rows.join('\n')
    const miss = out.find(r => !src.includes(r.value.toFixed(2)) && !src.includes(r.value.toLocaleString('en-US', { minimumFractionDigits: 2 })))
    if (miss) return { ok: false, reason: `value ${miss.value.toFixed(2)} of ${miss.product} is not in the document` }
  }
  return { ok: true, rows: out, chemists, total, proof, unproven: proof === 'source_text' }
}
