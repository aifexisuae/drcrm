import 'server-only'
import { addDefaultRates } from '@/lib/commitments/default'
import { contentProblem } from '@/lib/statements/content'
import { loadSettings } from '@/lib/workflow'
import type { OrgCtx } from '@/lib/auth'
import { normalizeName } from '@/lib/forms'
import { readTable, kindOf } from '@/lib/statements/read'
import { parseTable, parseDay, parseClearedTill, nextCodes, type Kind, type RowErr } from './rows'
import { planDoctors, type ExistingDoctor } from './doctors-plan'
import { chemistPatch, linkEndChange, type ChemistNow } from './update-plan'
import { checkFileMatchesKind, sampleRows } from './guard'
import { normCode } from '@/lib/statements/match'
import { parseNumber } from '@/lib/statements/parse'
import { priceDate } from '@/lib/statements/stocksale'

export type ImportResult = { dry: boolean; kind: Kind; total: number; created: number; updated?: number; skipped: number; errors: RowErr[]; fatal?: string; warnings?: string[]; sample?: { cols: string[]; rows: string[][] } }

async function all<T>(q: (a: number, b: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let f = 0; ; f += 1000) {
    const { data, error } = await q(f, f + 999)
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  return out
}

async function insertChunks(rows: Record<string, unknown>[], table: string, ctx: OrgCtx, rowOf: (i: number) => number, errors: RowErr[]): Promise<{ id: string; i: number }[]> {
  // Inserts in chunks; if a chunk fails, retries row by row so one bad row never blocks the rest.
  const made: { id: string; i: number }[] = []
  for (let s = 0; s < rows.length; s += 200) {
    const part = rows.slice(s, s + 200)
    const { data, error } = await ctx.sb.from(table).insert(part).select('id')
    if (!error && data) { data.forEach((d, k) => made.push({ id: d.id, i: s + k })); continue }
    for (let k = 0; k < part.length; k++) {
      const one = await ctx.sb.from(table).insert(part[k]).select('id').single()
      if (one.error) errors.push({ row: rowOf(s + k), message: one.error.message.includes('row-level') ? `Not permitted. The database refused this row (${one.error.message}).` : one.error.message })
      else made.push({ id: one.data.id, i: s + k })
    }
  }
  return made
}

/** Remembers which records an import created, so they can be undone later (doctors and HQ / Cities only). */
async function recordBatch(ctx: OrgCtx, kind: 'doctors' | 'hqs', fileName: string, ids: string[]) {
  if (!ids.length) return
  await ctx.sb.from('import_batches').insert({ org_id: ctx.org.id, kind, file_name: fileName.slice(0, 300), created_ids: ids })
}

export async function runImport(ctx: OrgCtx, kind: Kind, file: File, dry: boolean, ack = false): Promise<ImportResult> {
  const base: ImportResult = { dry, kind, total: 0, created: 0, skipped: 0, errors: [] }
  if (file.size === 0) return { ...base, fatal: 'The file is empty.' }
  if (file.size > 4 * 1024 * 1024) return { ...base, fatal: 'The file is larger than 4 MB. Split it into parts.' }
  if (!['csv', 'xlsx'].includes(kindOf(file.name))) return { ...base, fatal: 'Upload the template as .csv or .xlsx.' }
  let table: unknown[][]
  const bytes = Buffer.from(await file.arrayBuffer())
  const bad = contentProblem(file.name, bytes)
  if (bad) return { ...base, fatal: bad }
  try { table = await readTable(bytes, file.name) } catch (e) { return { ...base, fatal: (e as Error).message } }
  // Safety: the columns (and the file name) must fit what was chosen, or nothing is imported.
  const guard = checkFileMatchesKind(kind, table, file.name)
  if (guard.block) return { ...base, fatal: guard.block }
  if (!dry && guard.warnings.length && !ack) return { ...base, warnings: guard.warnings, fatal: 'Nothing was imported. Run Check file again and tick the box to confirm the warning(s).' }
  const parsed = parseTable(kind, table)
  if (parsed.fatal) return { ...base, fatal: parsed.fatal }
  const { sb, org } = ctx
  const errors: RowErr[] = [...parsed.errors]
  const skip = (row: number, message: string) => { errors.push({ row, message }) }
  let created = 0
  let updated = 0

  if (kind === 'hqs') {
    const existing = await all<{ name: string }>((a, b) => sb.from('hq_cities').select('name').eq('org_id', org.id).order('id').range(a, b))
    const taken = new Set(existing.map(h => h.name.trim().toLowerCase()))
    const good: { row: number; rec: Record<string, unknown> }[] = []
    for (const { row, v } of parsed.rows) {
      const name = v.name.replace(/\s+/g, ' ').trim()
      if (name.length > 120) { skip(row, 'The HQ / City name is longer than 120 characters.'); continue }
      const k = name.toLowerCase()
      if (taken.has(k)) { skip(row, `${name} is already in the list.`); continue }
      taken.add(k)
      good.push({ row, rec: { org_id: org.id, name } })
    }
    if (!dry) { const made = await insertChunks(good.map(g => g.rec), 'hq_cities', ctx, i => good[i].row, errors); created = made.length; await recordBatch(ctx, 'hqs', file.name, made.map(m => m.id)) }
    else created = good.length
  }

  if (kind === 'territories') {
    const existing = await all<{ name: string }>((a, b) => sb.from('territories').select('name').eq('org_id', org.id).order('id').range(a, b))
    const taken = new Set(existing.map(h => h.name.trim().toLowerCase()))
    const good: { row: number; rec: Record<string, unknown> }[] = []
    for (const { row, v } of parsed.rows) {
      const name = v.name.replace(/\s+/g, ' ').trim()
      if (name.length > 80) { skip(row, 'The Territory name is longer than 80 characters.'); continue }
      const k = name.toLowerCase()
      if (taken.has(k)) { skip(row, `${name} is already in the list.`); continue }
      taken.add(k)
      good.push({ row, rec: { org_id: org.id, name } })
    }
    if (!dry) { const made = await insertChunks(good.map(g => g.rec), 'territories', ctx, i => good[i].row, errors); created = made.length }
    else created = good.length
  }

  if (kind === 'productmrs' || kind === 'doctormrs') {
    // One row = one link. Codes must exist; a link already there is skipped; a clash (a second MR for the same doctor and product in the same period) is refused by the database and reported against its row, and the rest of the file still loads.
    const isProduct = kind === 'productmrs'
    const table = isProduct ? 'product_mrs' : 'doctor_mrs'
    const ownerTable = isProduct ? 'products' : 'doctors'
    const ownCol = isProduct ? 'product_id' : 'doctor_id'
    const owners = await all<{ id: string; code: string }>((a, b) => sb.from(ownerTable).select('id,code').eq('org_id', org.id).order('id').range(a, b))
    const mrList = await all<{ id: string; code: string }>((a, b) => sb.from('mrs').select('id,code').eq('org_id', org.id).eq('active', true).order('id').range(a, b))
    const ownerBy = new Map(owners.map(o => [o.code.toLowerCase(), o.id]))
    const mrBy = new Map(mrList.map(m => [m.code.toLowerCase(), m.id]))
    const have = new Map<string, { id: string; valid_to: string | null }>((await all<{ k: string }>((a, b) => sb.from(table).select(`k:id,${ownCol},mr_id,valid_from,valid_to`).eq('org_id', org.id).order('id').range(a, b) as never)).map(x => { const r = x as unknown as Record<string, string | null>; return [`${r[ownCol]}|${r.mr_id}|${r.valid_from}`, { id: String(r.k), valid_to: r.valid_to }] as [string, { id: string; valid_to: string | null }] }))
    const good: { row: number; rec: Record<string, unknown> }[] = []
    const ends: { row: number; id: string; valid_to: string }[] = []
    for (const { row, v } of parsed.rows) {
      const ownerId = ownerBy.get((isProduct ? v.product_code : v.doctor_code).trim().toLowerCase())
      if (!ownerId) { skip(row, `${isProduct ? 'Product' : 'Doctor'} code “${isProduct ? v.product_code : v.doctor_code}” was not found.`); continue }
      const mrId = mrBy.get(v.mr_code.trim().toLowerCase())
      if (!mrId) { skip(row, `MR code “${v.mr_code}” was not found, or the MR is inactive.`); continue }
      const from = parseDay(v.valid_from), to = v.valid_to ? parseDay(v.valid_to) : null
      if (!from) { skip(row, `Valid from “${v.valid_from}” is not a date. Use 2026-04-01 or 01/04/2026.`); continue }
      if (v.valid_to && !to) { skip(row, `Valid to “${v.valid_to}” is not a date.`); continue }
      if (to && to < from) { skip(row, 'Valid to is before valid from.'); continue }
      const k = `${ownerId}|${mrId}|${from}`
      const cur = have.get(k)
      if (cur) {
        // The link is already there: a different end date in the file changes it (this is how a link is ended in bulk). A blank end date leaves it alone.
        const ch = linkEndChange({ id: cur.id, valid_to: cur.valid_to }, to)
        if (!ch.change) { skip(row, 'This link already exists, no change.'); continue }
        if (ch.valid_to && ch.valid_to < from) { skip(row, 'Valid to is before valid from.'); continue }
        cur.valid_to = ch.valid_to
        ends.push({ row, id: cur.id, valid_to: ch.valid_to as string })
        continue
      }
      have.set(k, { id: '', valid_to: to })
      good.push({ row, rec: { org_id: org.id, [ownCol]: ownerId, mr_id: mrId, valid_from: from, valid_to: to } })
    }
    if (dry) { created = good.length; updated = ends.length }
    else {
      for (const e of ends) {
        const { error, count } = await sb.from(table).update({ valid_to: e.valid_to }, { count: 'exact' }).eq('id', e.id).eq('org_id', org.id)
        if (error) skip(e.row, error.message.includes('row-level') ? 'Not permitted.' : error.message)
        else if (!count) skip(e.row, 'Not permitted or not found.')
        else updated += 1
      }
      for (const g of good) {
        const { error } = await sb.from(table).insert(g.rec)
        if (error) skip(g.row, error.message.includes('row-level') ? 'Not permitted.' : error.message)
        else created += 1
      }
    }
  }

  if (kind === 'mrtargets') {
    // One row = one target for an MR, a product and a month. A row for a month that already has a target changes it.
    const mrList = await all<{ id: string; code: string }>((a, b) => sb.from('mrs').select('id,code').eq('org_id', org.id).order('id').range(a, b))
    const prods = await all<{ id: string; code: string }>((a, b) => sb.from('products').select('id,code').eq('org_id', org.id).order('id').range(a, b))
    const mrBy = new Map(mrList.map(m => [m.code.toLowerCase(), m.id])), prBy = new Map(prods.map(p => [p.code.toLowerCase(), p.id]))
    const have = new Map((await all<{ id: string; mr_id: string; product_id: string; month: string }>((a, b) => sb.from('mr_targets').select('id,mr_id,product_id,month').eq('org_id', org.id).order('id').range(a, b))).map(t => [`${t.mr_id}|${t.product_id}|${String(t.month).slice(0, 7)}`, t.id]))
    const num = (s: string) => { const t = (s ?? '').replace(/,/g, '').trim(); if (!t) return null; const n = Number(t); return Number.isFinite(n) && n >= 0 ? n : NaN }
    const seen = new Set<string>()
    for (const { row, v } of parsed.rows) {
      const mrId = mrBy.get(v.mr_code.trim().toLowerCase()); if (!mrId) { skip(row, `MR code “${v.mr_code}” was not found.`); continue }
      const prId = prBy.get(v.product_code.trim().toLowerCase()); if (!prId) { skip(row, `Product code “${v.product_code}” was not found.`); continue }
      const m = /^(\d{4})[-/](\d{1,2})(?:[-/]\d{1,2})?$/.exec(v.month.trim()); const mo = m ? `${m[1]}-${m[2].padStart(2, '0')}` : ''
      if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) { skip(row, `Month “${v.month}” is not a month. Use 2026-04 (a date in that month also works).`); continue }
      const tv = num(v.target_value), tq = num(v.target_qty)
      if (Number.isNaN(tv) || Number.isNaN(tq)) { skip(row, 'Target value and quantity must be numbers, zero or more.'); continue }
      if (tv == null && tq == null) { skip(row, 'Give a target value, a target quantity, or both.'); continue }
      const key = `${mrId}|${prId}|${mo}`
      if (seen.has(key)) { skip(row, 'This MR, product and month appear twice in the file.'); continue }
      seen.add(key)
      if (dry) { created += 1; continue }
      const id = have.get(key)
      const { error } = id ? await sb.from('mr_targets').update({ target_value: tv, target_qty: tq }).eq('id', id).eq('org_id', org.id) : await sb.from('mr_targets').insert({ org_id: org.id, mr_id: mrId, product_id: prId, month: `${mo}-01`, target_value: tv, target_qty: tq })
      if (error) skip(row, error.message.includes('row-level') ? 'Not permitted.' : error.message)
      else created += 1
    }
  }

  if (kind === 'mrs') {
    // New MR (blank code) or update (code found). Territories must be in the Territories list; each is added from the joining date (or today) unless the MR already has it.
    const terrList = await all<{ id: string; name: string }>((a, b) => sb.from('territories').select('id,name').eq('org_id', org.id).eq('active', true).order('id').range(a, b))
    const terrByKey = new Map(terrList.map(t => [t.name.replace(/\s+/g, ' ').trim().toLowerCase(), t.id]))
    const existing = await all<{ id: string; code: string }>((a, b) => sb.from('mrs').select('id,code').eq('org_id', org.id).order('id').range(a, b))
    const byCode = new Map(existing.map(m => [m.code.toLowerCase(), m.id]))
    const links = await all<{ mr_id: string; territory_id: string }>((a, b) => sb.from('mr_territories').select('mr_id,territory_id,valid_to').eq('org_id', org.id).is('valid_to', null).order('id').range(a, b))
    const have = new Set(links.map(l => `${l.mr_id}|${l.territory_id}`))
    const taken = new Set(existing.map(m => m.code.toLowerCase()))
    const todayStr = new Date().toISOString().slice(0, 10)
    type G = { row: number; id?: string; code: string; name: string; joined: string | null; left: string | null; terr: string[] }
    const good: G[] = []
    const seen = new Set<string>()
    for (const { row, v } of parsed.rows) {
      const joined = v.joined_on ? parseDay(v.joined_on) : null
      const left = v.left_on ? parseDay(v.left_on) : null
      if (v.joined_on && !joined) { skip(row, `Joining date “${v.joined_on}” is not a date. Use 2026-01-31 or 31/01/2026.`); continue }
      if (v.left_on && !left) { skip(row, `Leaving date “${v.left_on}” is not a date. Use 2026-01-31 or 31/01/2026.`); continue }
      if (joined && left && left < joined) { skip(row, 'The leaving date is before the joining date.'); continue }
      const names = (v.territories ?? '').split(/[;|]/).map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean)
      const ids: string[] = []
      let ok = true
      for (const n of names) { const id = terrByKey.get(n.toLowerCase()); if (!id) { skip(row, `Territory “${n}” is not in the Territories list. Fix the spelling, or add it to the list first.`); ok = false; break } ids.push(id) }
      if (!ok) continue
      const code = (v.code ?? '').trim()
      if (code && seen.has(code.toLowerCase())) { skip(row, `The code ${code} appears twice in the file.`); continue }
      if (code) seen.add(code.toLowerCase())
      good.push({ row, id: code ? byCode.get(code.toLowerCase()) : undefined, code, name: v.name, joined, left, terr: ids })
    }
    const fresh = good.filter(g => !g.id)
    const nums = [...taken].map(c => Number(/^mr-(\d+)$/.exec(c)?.[1] ?? 0))
    let next = Math.max(0, ...nums)
    for (const g of fresh) { if (!g.code) { next += 1; g.code = `MR-${String(next).padStart(4, '0')}` } }
    created = fresh.length; updated = good.length - fresh.length
    if (!dry) {
      created = 0; updated = 0
      for (const g of good) {
        let id = g.id
        if (id) {
          const { error } = await sb.from('mrs').update({ name: g.name, ...(g.joined ? { joined_on: g.joined } : {}), ...(g.left ? { left_on: g.left } : {}) }).eq('id', id).eq('org_id', org.id)
          if (error) { skip(g.row, error.message); continue }
          updated += 1
        } else {
          const { data, error } = await sb.from('mrs').insert({ org_id: org.id, code: g.code, name: g.name, joined_on: g.joined, left_on: g.left, active: !g.left }).select('id').single()
          if (error || !data) { skip(g.row, error?.message.includes('mrs_org_code') ? `The code ${g.code} is already used by another MR.` : (error?.message ?? 'Could not add.')); continue }
          id = data.id as string; created += 1
        }
        const add = g.terr.filter(t => !have.has(`${id}|${t}`))
        if (add.length) {
          const { error } = await sb.from('mr_territories').insert(add.map(t => ({ org_id: org.id, mr_id: id, territory_id: t, valid_from: g.joined ?? todayStr })))
          if (error) skip(g.row, `The MR was saved but its territories were not: ${error.message}`)
          else add.forEach(t => have.add(`${id}|${t}`))
        }
      }
    }
  }

  if (kind === 'doctors') {
    // HQ / City must be one of the names in the HQ / Cities list (any capitals; the list's own spelling is stored).
    const hqList = await all<{ name: string }>((a, b) => sb.from('hq_cities').select('name').eq('org_id', org.id).eq('active', true).order('id').range(a, b))
    const hqByKey = new Map(hqList.map(h => [h.name.replace(/\s+/g, ' ').trim().toLowerCase(), h.name]))
    const terrList = await all<{ name: string }>((a, b) => sb.from('territories').select('name').eq('org_id', org.id).eq('active', true).order('id').range(a, b))
    const terrByKey = new Map(terrList.map(t => [t.name.replace(/\s+/g, ' ').trim().toLowerCase(), t.name]))
    const existing = await all<ExistingDoctor>((a, b) => sb.from('doctors').select('id,code,name,territory,hq').eq('org_id', org.id).order('id').range(a, b))
    const { data: mem } = await sb.from('memberships').select('user_id,profile:profiles!memberships_user_id_fkey(email)').eq('org_id', org.id).in('status', ['active', 'invited'])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const userByEmail = new Map((mem ?? []).map(m => [String((m as any).profile?.email ?? '').toLowerCase(), m.user_id as string]))
    const plan = planDoctors({ rows: parsed.rows, existing, hqByKey, terrByKey, userByEmail, orgId: org.id, orgCountry: org.country })
    errors.push(...plan.errors)
    if (dry) { created = plan.creates.length; updated = plan.updates.length }
    else {
      const made = await insertChunks(plan.creates.map(g => g.rec), 'doctors', ctx, i => plan.creates[i].row, errors)
      created = made.length
      await recordBatch(ctx, 'doctors', file.name, made.map(m => m.id))
      await addDefaultRates(org.id, made.map(m => m.id))   // new doctors start at the default percentage
      // Updates go through in small parallel groups so a big file does not take minutes.
      for (let u = 0; u < plan.updates.length; u += 20) {
        await Promise.all(plan.updates.slice(u, u + 20).map(async x => {
          const { error, count } = await sb.from('doctors').update(x.patch, { count: 'exact' }).eq('id', x.id).eq('org_id', org.id)
          if (error) errors.push({ row: x.row, message: error.message.includes('row-level') ? `Not permitted. The database refused this row (${error.message}).` : error.message })
          else if (!count) errors.push({ row: x.row, message: 'Not permitted or not found.' })
          else updated++
        }))
      }
    }
  }

  if (kind === 'pharmacies') {
    const existing = await all<ChemistNow>((a, b) =>
      sb.from('pharmacies').select('id,code,registered_name,trading_name,address,city,tax_id_type,tax_id').eq('org_id', org.id).order('id').range(a, b))
    const byCodeNow = new Map(existing.map(p => [p.code.toLowerCase(), p]))
    const upd: { row: number; id: string; patch: Record<string, string | null>; aliases: string[] }[] = []
    const aliasRows = await all<{ normalized: string }>((a, b) => sb.from('pharmacy_aliases').select('normalized').eq('org_id', org.id).order('id').range(a, b))
    const taken = new Set(existing.map(p => p.code.toLowerCase()))
    const names = new Set([...existing.map(p => normalizeName(p.registered_name)), ...aliasRows.map(a => a.normalized)])
    const tax = new Set(existing.filter(p => p.tax_id).map(p => `${p.tax_id_type}|${p.tax_id}`.toLowerCase()))
    const seenCode = new Set<string>()
    const good: { row: number; rec: Record<string, unknown>; aliases: string[]; needsCode: boolean }[] = []
    for (const { row, v } of parsed.rows) {
      if (v.code) {
        const k = v.code.toLowerCase()
        if (seenCode.has(k)) { skip(row, `Code ${v.code} appears twice in the file.`); continue }
        seenCode.add(k)
        const now = byCodeNow.get(k)
        if (now) {
          // Existing chemist: the cells in the file change it. Blank cells are left as they are. New aliases are added.
          const patch = chemistPatch(now, v as never)
          const aliases = v.aliases.split(/[;|]/).map(s => s.trim()).filter(Boolean).filter(a => { const n = normalizeName(a); if (n.length < 2 || names.has(n)) return false; names.add(n); return true })
          if (!Object.keys(patch).length && !aliases.length) { skip(row, `Chemist ${v.code}: no change.`); continue }
          upd.push({ row, id: now.id, patch, aliases })
          continue
        }
      }
      const nm = normalizeName(v.registered_name)
      if (nm.length < 2) { skip(row, 'The registered name has no usable letters or numbers.'); continue }
      // Several pharmacies may share a name (chains, branches): the pharmacy code is the unique identifier.
      const tt = v.tax_id ? (v.tax_id_type || 'TAX') : null
      if (v.tax_id) { const k = `${tt}|${v.tax_id}`.toLowerCase(); if (tax.has(k)) { skip(row, `Tax ID ${v.tax_id} is already registered.`); continue } tax.add(k) }
      names.add(nm)
      const aliases = v.aliases.split(/[;|]/).map(s => s.trim()).filter(Boolean).filter(a => { const n = normalizeName(a); if (n.length < 2 || names.has(n)) return false; names.add(n); return true })
      good.push({ row, needsCode: !v.code, aliases, rec: { org_id: org.id, code: v.code || null, registered_name: v.registered_name, trading_name: v.trading_name || null, address: v.address || null, city: v.city || null, country: org.country, tax_id_type: tt, tax_id: v.tax_id || null } })
    }
    const gen = nextCodes('PH', new Set([...taken, ...seenCode]), good.filter(g => g.needsCode).length)
    let gi = 0
    for (const g of good) if (g.needsCode) g.rec.code = gen[gi++]
    if (dry) { created = good.length; updated = upd.length }
    else {
      for (const u of upd) {
        if (Object.keys(u.patch).length) {
          const { error, count } = await sb.from('pharmacies').update(u.patch, { count: 'exact' }).eq('id', u.id).eq('org_id', org.id)
          if (error) { skip(u.row, error.message.includes('row-level') ? 'Not permitted.' : error.message.includes('tax') ? 'That Tax ID is already registered to another chemist.' : error.message); continue }
          if (!count) { skip(u.row, 'Not permitted or not found.'); continue }
        }
        if (u.aliases.length) {
          const { error } = await sb.from('pharmacy_aliases').insert(u.aliases.map(a => ({ org_id: org.id, pharmacy_id: u.id, alias: a, normalized: normalizeName(a) })))
          if (error) { skip(u.row, 'Aliases could not be saved: ' + error.message); continue }
        }
        updated += 1
      }
      const made = await insertChunks(good.map(g => g.rec), 'pharmacies', ctx, i => good[i].row, errors)
      created = made.length
      const al = made.flatMap(m => good[m.i].aliases.map(a => ({ org_id: org.id, pharmacy_id: m.id, alias: a, normalized: normalizeName(a) })))
      for (let s = 0; s < al.length; s += 200) {
        const { error } = await sb.from('pharmacy_aliases').insert(al.slice(s, s + 200))
        if (error) errors.push({ row: 0, message: 'Some aliases could not be saved: ' + error.message })
      }
    }
  }

  if (kind === 'distributors') {
    const existing = await all<{ name: string }>((a, b) => sb.from('distributors').select('name').eq('org_id', org.id).order('id').range(a, b))
    const names = new Set(existing.map(d => normalizeName(d.name)))
    const good: { row: number; rec: Record<string, unknown> }[] = []
    for (const { row, v } of parsed.rows) {
      const nm = normalizeName(v.name)
      if (nm.length < 2) { skip(row, 'The name has no usable letters or numbers.'); continue }
      if (names.has(nm)) { skip(row, `Distributor “${v.name}” already exists.`); continue }
      const country = (v.country || org.country).toUpperCase()
      if (!/^[A-Z]{2}$/.test(country)) { skip(row, `Country “${v.country}” must be a two-letter code such as AE or IN.`); continue }
      names.add(nm)
      good.push({ row, rec: { org_id: org.id, name: v.name, country, tax_id_type: v.tax_id ? (v.tax_id_type || 'TAX') : null, tax_id: v.tax_id || null, aliases: [...new Set(v.aliases.split(';').map(x => x.trim()).filter(x => x.length >= 2))].slice(0, 20) } })
    }
    if (!dry) created = (await insertChunks(good.map(g => g.rec), 'distributors', ctx, i => good[i].row, errors)).length
    else created = good.length
  }

  if (kind === 'products') {
    const existing = await all<{ id: string; code: string; name: string; pack: string | null }>((a, b) => sb.from('products').select('id,code,name,pack').eq('org_id', org.id).order('id').range(a, b))
    const prices = await all<{ product_id: string; valid_from: string }>((a, b) => sb.from('product_prices').select('product_id,valid_from').eq('org_id', org.id).order('id').range(a, b))
    const byCode = new Map(existing.map(p => [p.code.toLowerCase(), p.id]))
    const byName = new Map(existing.map(p => [normalizeName(`${p.name} ${p.pack ?? ''}`), p.id]))
    const taken = new Set(existing.map(p => p.code.toLowerCase()))
    const havePrice = new Set(prices.map(p => `${p.product_id}|${p.valid_from}`))
    const newKey = new Set<string>()
    type G = { row: number; code: string | null; name: string; pack: string | null; aliases: string[]; existingId: string | null; nrv: number | null; ptr: number | null; from: string }
    const good: G[] = []
    for (const { row, v } of parsed.rows) {
      // NRV and PTR may both be left blank: the product is added without a price (enough when the statement's own value is counted)
      const noPrice = v.nrv.trim() === '' && v.ptr.trim() === ''
      const nrv = noPrice ? null : parseNumber(v.nrv), ptr = noPrice ? null : parseNumber(v.ptr)
      if (!noPrice && (nrv === null || nrv < 0)) { skip(row, `NRV “${v.nrv}” is not a valid amount. Give both NRV and PTR, or leave both blank.`); continue }
      if (!noPrice && (ptr === null || ptr < 0)) { skip(row, `PTR “${v.ptr}” is not a valid amount. Give both NRV and PTR, or leave both blank.`); continue }
      const from = priceDate(v.valid_from)
      if (!from) { skip(row, `“${v.valid_from}” is not a valid date. Use 2026-10-01 or 01/10/2026.`); continue }
      const nameKey = normalizeName(`${v.name} ${v.pack}`)
      const existingId = (v.code && byCode.get(v.code.toLowerCase())) || byName.get(nameKey) || null
      if (!existingId && v.code && taken.has(v.code.toLowerCase())) { skip(row, `Code ${v.code} already exists.`); continue }
      if (existingId && noPrice) { skip(row, 'This product already exists and no price was given.'); continue }
      if (existingId && havePrice.has(`${existingId}|${from}`)) { skip(row, 'A price for this product and date already exists.'); continue }
      const dupKey = `${existingId ?? (v.code || nameKey)}|${noPrice ? 'none' : from}`
      if (newKey.has(dupKey)) { skip(row, 'This product and date appear twice in the file.'); continue }
      newKey.add(dupKey)
      const aliases = v.aliases.split(/[;|]/).map(s => s.trim()).filter(Boolean)
      good.push({ row, code: v.code || null, name: v.name, pack: v.pack || null, aliases, existingId, nrv, ptr, from })
    }
    // Rows for the same new product (same code or name+pack) share one product record.
    const fresh = new Map<string, G>()
    for (const g of good.filter(g => !g.existingId)) { const k = g.code?.toLowerCase() ?? normalizeName(`${g.name} ${g.pack ?? ''}`); if (!fresh.has(k)) fresh.set(k, g) }
    const gen = nextCodes('PR', new Set([...taken, ...[...fresh.values()].flatMap(g => (g.code ? [g.code.toLowerCase()] : []))]), [...fresh.values()].filter(g => !g.code).length)
    let gi = 0
    for (const g of fresh.values()) if (!g.code) g.code = gen[gi++]
    if (dry) created = good.length
    else {
      const list = [...fresh.values()]
      const made = await insertChunks(list.map(g => ({ org_id: org.id, code: g.code, name: g.name, pack: g.pack, aliases: g.aliases })), 'products', ctx, i => list[i].row, errors)
      const idOf = new Map<string, string>()
      for (const m of made) { const g = list[m.i]; idOf.set(g.code!.toLowerCase(), m.id); idOf.set(normalizeName(`${g.name} ${g.pack ?? ''}`), m.id) }
      const priceRows = good.flatMap(g => {
        const id = g.existingId ?? idOf.get(g.code?.toLowerCase() ?? '') ?? idOf.get(normalizeName(`${g.name} ${g.pack ?? ''}`))
        if (!id || g.nrv === null || g.ptr === null) return []
        return [{ row: g.row, rec: { org_id: org.id, product_id: id, valid_from: g.from, nrv: g.nrv, ptr: g.ptr } }]
      })
      created = (await insertChunks(priceRows.map(r => r.rec), 'product_prices', ctx, i => priceRows[i].row, errors)).length
    }
  }

  if (kind === 'chemistcodes' || kind === 'mappings') {
    const dists = await all<{ id: string; name: string }>((a, b) => sb.from('distributors').select('id,name').eq('org_id', org.id).order('id').range(a, b))
    const phs = await all<{ id: string; code: string; registered_name: string }>((a, b) => sb.from('pharmacies').select('id,code,registered_name').eq('org_id', org.id).order('id').range(a, b))
    const links = await all<{ pharmacy_id: string; distributor_id: string; distributor_code: string | null }>((a, b) => sb.from('pharmacy_distributors').select('pharmacy_id,distributor_id,distributor_code').eq('org_id', org.id).order('pharmacy_id').range(a, b))
    const dn = new Map(dists.map(d => [normalizeName(d.name), d.id]))
    const pm = new Map(phs.map(p => [p.code.toLowerCase(), p.id]))
    const pn = new Map<string, string[]>()
    for (const p of phs) { const k = normalizeName(p.registered_name); pn.set(k, [...(pn.get(k) ?? []), p.id]) }
    const byCode = new Map<string, string>()
    for (const l of links) if (l.distributor_code) byCode.set(`${l.distributor_id}|${normCode(l.distributor_code)}`, l.pharmacy_id)
    const linked = new Set(links.map(l => `${l.pharmacy_id}|${l.distributor_id}`))

    if (kind === 'chemistcodes') {
      const good: { row: number; rec: Record<string, unknown> }[] = []
      const seen = new Map<string, string>()
      for (const { row, v } of parsed.rows) {
        const d = dn.get(normalizeName(v.distributor))
        if (!d) { skip(row, `Distributor “${v.distributor}” not found. Import distributors first.`); continue }
        let p: string | undefined
        if (v.pharmacy_code) { p = pm.get(v.pharmacy_code.toLowerCase()); if (!p) { skip(row, `Chemist code ${v.pharmacy_code} not found.`); continue } }
        else if (v.pharmacy_name) {
          const hit = pn.get(normalizeName(v.pharmacy_name)) ?? []
          if (hit.length !== 1) { skip(row, hit.length ? `“${v.pharmacy_name}” matches more than one chemist. Use the chemist code.` : `Chemist “${v.pharmacy_name}” not found. Import chemists first.`); continue }
          p = hit[0]
        } else { skip(row, 'Give a chemist code or a chemist name.'); continue }
        const ck = normCode(v.chemist_code), key = `${d}|${ck}`
        if (!ck) { skip(row, 'The chemist code is blank.'); continue }
        const other = byCode.get(key) ?? seen.get(key)
        if (other && other !== p) { skip(row, `Chemist code ${v.chemist_code} already belongs to another chemist for this distributor.`); continue }
        seen.set(key, p)
        good.push({ row, rec: { org_id: org.id, pharmacy_id: p, distributor_id: d, distributor_code: v.chemist_code.trim() } })
      }
      if (dry) created = good.length
      else for (let s0 = 0; s0 < good.length; s0 += 200) {
        const part = good.slice(s0, s0 + 200)
        const { error } = await sb.from('pharmacy_distributors').upsert(part.map(g => g.rec), { onConflict: 'pharmacy_id,distributor_id' })
        if (!error) { created += part.length; continue }
        for (const g of part) {
          const one = await sb.from('pharmacy_distributors').upsert(g.rec, { onConflict: 'pharmacy_id,distributor_id' })
          if (one.error) errors.push({ row: g.row, message: one.error.message.includes('row-level') ? 'Not permitted.' : one.error.message }); else created++
        }
      }
      void linked
    } else {
      const docs = await all<{ id: string; code: string }>((a, b) => sb.from('doctors').select('id,code').eq('org_id', org.id).order('id').range(a, b))
      const maps = await all<{ doctor_id: string; pharmacy_id: string; product_id: string | null; valid_from: string; valid_to: string | null }>((a, b) =>
        sb.from('doctor_pharmacy_map').select('doctor_id,pharmacy_id,product_id,valid_from,valid_to').eq('org_id', org.id).in('status', ['proposed', 'approved']).order('id').range(a, b))
      const prodRows = await all<{ id: string; code: string }>((a, b) => sb.from('products').select('id,code').eq('org_id', org.id).order('id').range(a, b))
      const prodByCode = new Map(prodRows.map(p => [p.code.toLowerCase(), p.id]))
      const dm = new Map(docs.map(d => [d.code.toLowerCase(), d.id]))
      const have = new Set(maps.map(m => `${m.doctor_id}|${m.pharmacy_id}|${m.product_id ?? ''}|${m.valid_from}`))
      const good: { row: number; rec: Record<string, unknown> }[] = []
      for (const { row, v } of parsed.rows) {
        const d = dm.get(v.doctor_code.toLowerCase())
        if (!d) { skip(row, `Doctor code ${v.doctor_code} not found. Import doctors first.`); continue }
        let p: string | undefined
        if (v.pharmacy_code) { p = pm.get(v.pharmacy_code.toLowerCase()); if (!p) { skip(row, `Chemist code ${v.pharmacy_code} not found. Import chemists first.`); continue } }
        else if (v.chemist_code) {
          const dist = dn.get(normalizeName(v.distributor))
          if (!dist) { skip(row, v.distributor ? `Distributor “${v.distributor}” not found.` : 'Give the distributor together with the chemist code.'); continue }
          p = byCode.get(`${dist}|${normCode(v.chemist_code)}`)
          if (!p) { skip(row, `Chemist code ${v.chemist_code} is not registered for ${v.distributor}. Import the chemist codes first.`); continue }
        } else { skip(row, 'Give a chemist code, or a distributor with a chemist code.'); continue }
        const day = parseDay(v.valid_from)
        if (!day) { skip(row, `“${v.valid_from}” is not a valid date. Use 2026-07-01 or 01/07/2026.`); continue }
        let prod: string | null = null
        if (v.product_code) { prod = prodByCode.get(v.product_code.toLowerCase()) ?? null; if (!prod) { skip(row, `Product code ${v.product_code} not found. Import products first.`); continue } }
        const shared = !prod && [...maps.map(m => ({ ...m })), ...good.map(g => ({ doctor_id: g.rec.doctor_id as string, pharmacy_id: g.rec.pharmacy_id as string, product_id: g.rec.product_id as string | null, valid_from: g.rec.valid_from as string, valid_to: null as string | null }))]
          .some(m => m.pharmacy_id === p && m.doctor_id !== d && m.product_id === null && (!m.valid_to || m.valid_to >= day))
        if (shared) { skip(row, 'This chemist is already linked to another doctor for all products. Name the product (Product code) on each mapping to split it.'); continue }
        const k = `${d}|${p}|${prod ?? ''}|${day}`
        if (have.has(k)) { skip(row, 'This mapping already exists.'); continue }
        have.add(k)
        good.push({ row, rec: { org_id: org.id, doctor_id: d, pharmacy_id: p, product_id: prod, valid_from: day, note: v.note || null } })
      }
      if (!dry) {
        const made = await insertChunks(good.map(g => g.rec), 'doctor_pharmacy_map', ctx, i => good[i].row, errors)
        created = made.length
        // When Approval workflow does not require mappings to be approved, they take effect now instead of waiting as proposed.
        if (made.length && !(await loadSettings(ctx.sb, org.id)).mapping.enabled) {
          for (let s0 = 0; s0 < made.length; s0 += 200) await ctx.sb.from('doctor_pharmacy_map').update({ status: 'approved' }).eq('org_id', org.id).eq('status', 'proposed').in('id', made.slice(s0, s0 + 200).map(m => m.id))
        }
      }
      else created = good.length
    }
  }

  return { dry, kind, total: parsed.rows.length + parsed.errors.length, created, updated, skipped: errors.length, errors: errors.sort((a, b) => a.row - b.row), warnings: guard.warnings, sample: sampleRows(kind, parsed.rows) }
}
