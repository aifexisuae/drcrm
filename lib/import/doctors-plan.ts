// Decides, row by row, what a doctors upload does. Pure (no database), so it can be tested.
//   code given and found  -> UPDATE that doctor with the values in the row
//   code given, not found -> CREATE a doctor with that code
//   no code               -> CREATE a doctor with the next running DR-number (unless the same name + territory + HQ already exists)
import { normalizeName } from '../forms'
import { parseClearedTill, runningCodes, type RowErr } from './rows'

export type ExistingDoctor = { id: string; code: string; name: string; territory: string | null; hq: string | null }
export type DoctorPlan = {
  creates: { row: number; rec: Record<string, unknown>; needsCode: boolean }[]
  updates: { row: number; id: string; patch: Record<string, unknown> }[]
  errors: RowErr[]
}

const key = (name: string, territory: string | null, hq: string | null) => [normalizeName(name), normalizeName(territory ?? ''), normalizeName(hq ?? '')].join('|')

export function planDoctors(input: {
  rows: { row: number; v: Record<string, string> }[]
  existing: ExistingDoctor[]
  terrByKey: Map<string, string>        // lower-cased Territory -> the list's own spelling
  hqByKey: Map<string, string>          // lower-cased HQ / City -> the list's own spelling
  userByEmail: Map<string, string>      // lower-cased email -> user id
  orgId: string
  orgCountry: string
}): DoctorPlan {
  const { rows, existing, terrByKey, hqByKey, userByEmail, orgId, orgCountry } = input
  const byCode = new Map(existing.map(d => [d.code.toLowerCase(), d]))
  const sameDoctor = new Set(existing.map(d => key(d.name, d.territory, d.hq)))
  const seenCode = new Set<string>()
  const plan: DoctorPlan = { creates: [], updates: [], errors: [] }
  const fail = (row: number, message: string) => { plan.errors.push({ row, message }) }

  for (const { row, v } of rows) {
    const hq = hqByKey.get(v.hq.replace(/\s+/g, ' ').trim().toLowerCase())
    if (!hq) { fail(row, hqByKey.size ? `HQ / City “${v.hq}” is not in the HQ / Cities list. Fix the spelling, or add it to the list first.` : 'The HQ / Cities list is empty. Import or add the HQ / Cities first.'); continue }
    const territory = terrByKey.get(v.territory.replace(/\s+/g, ' ').trim().toLowerCase())
    if (!territory) { fail(row, terrByKey.size ? `Territory “${v.territory}” is not in the Territories list. Fix the spelling, or add it to the list first.` : 'The Territories list is empty. Import or add the Territories first.'); continue }
    if (v.country && !/^[A-Za-z]{2}$/.test(v.country)) { fail(row, `Country “${v.country}” must be a two-letter code such as AE or IN.`); continue }
    const cleared = v.cleared_till ? parseClearedTill(v.cleared_till) : null
    if (v.cleared_till && !cleared) { fail(row, `Cleared till “${v.cleared_till}” is not a month or date. Use 2026-09 or 30/09/2026.`); continue }
    const cyc = v.settlement_cycle ? ({ monthly: 'monthly', month: 'monthly', m: 'monthly', quarterly: 'quarterly', quarter: 'quarterly', q: 'quarterly' } as Record<string, string>)[v.settlement_cycle.trim().toLowerCase()] : undefined
    if (v.settlement_cycle && !cyc) { fail(row, `Settlement cycle “${v.settlement_cycle}” must be Monthly or Quarterly.`); continue }
    let mr: string | undefined, asm: string | undefined
    // MR / ASM emails are not validated: if the email belongs to a user here the doctor is linked to that login, otherwise it is simply not linked (the row is still imported).
    if (v.mr_email) mr = userByEmail.get(v.mr_email.toLowerCase())
    if (v.asm_email) asm = userByEmail.get(v.asm_email.toLowerCase())

    // Only cells that have a value are written, so an update never blanks something the file leaves empty.
    const filled: Record<string, unknown> = { name: v.name, territory, hq }
    if (v.specialty) filled.specialty = v.specialty
    if (v.scheme) filled.scheme = v.scheme
    if (v.country) filled.country = v.country.toUpperCase()
    if (v.mr_name) filled.mr_name = v.mr_name
    if (cleared) filled.cleared_till = cleared
    if (cyc) filled.settlement_cycle = cyc
    if (mr) filled.mr_user_id = mr
    if (asm) filled.asm_user_id = asm

    const code = v.code.trim()
    if (code) {
      const k = code.toLowerCase()
      if (seenCode.has(k)) { fail(row, `Doctor code ${code} appears more than once in this file.`); continue }
      seenCode.add(k)
      const found = byCode.get(k)
      if (found) { plan.updates.push({ row, id: found.id, patch: filled }); continue }
      plan.creates.push({ row, needsCode: false, rec: { org_id: orgId, code, country: orgCountry, ...filled } })
      continue
    }
    const dk = key(v.name, v.territory, hq)
    if (sameDoctor.has(dk)) { fail(row, `${v.name} (${v.territory}, ${hq}) already exists. To change this doctor, put the doctor code in the file.`); continue }
    sameDoctor.add(dk)
    plan.creates.push({ row, needsCode: true, rec: { org_id: orgId, country: orgCountry, ...filled } })
  }
  // Numbers for the rows that came without a code, skipping every code already used.
  const gen = runningCodes('DR', [...byCode.keys(), ...seenCode], existing.length, plan.creates.filter(c => c.needsCode).length)
  let gi = 0
  for (const c of plan.creates) if (c.needsCode) c.rec.code = gen[gi++]
  return plan
}
