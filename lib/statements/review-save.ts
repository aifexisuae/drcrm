// Turns what a person chose on the match review screen into the changes to save. Pure (no database): the server action executes the plan.
// Products: the distributor's printed name and item code become aliases of the chosen product, unless another product already answers to that text.
// Chemists: the distributor's own chemist code is tied to the chosen pharmacy (so next month matches on the code), and the printed name becomes an alias.
import { normName, trailingCode, normCode } from './match'
import { norm } from './product-learn'

export type ProductPick = { productId: string; name: string; code: string; key?: string }
export type ChemistPick = { pharmacyId: string; raw: string; key?: string }
export type ProductLite = { id: string; code: string; name: string; pack: string | null; aliases: string[] }
export type CodeRow = { pharmacy_id: string; distributor_code: string | null }

export type Plan = {
  productAliases: { productId: string; aliases: string[] }[]
  codeUpserts: { pharmacyId: string; code: string }[]
  pharmacyAliases: { pharmacyId: string; alias: string; normalized: string }[]
  skipped: string[]
  /** Keys of the picks that were fully applied (nothing about them was skipped). */
  appliedKeys: string[]
}

export function stripCode(raw: string) { return raw.replace(/(?:^|\s)[A-Za-z]{0,3}\d{3,9}\s*$/, '').trim() }

export function planSave(o: {
  products: ProductLite[]; productPicks: ProductPick[]
  chemistPicks: ChemistPick[]; codeRows: CodeRow[]; otherCodeOwners: Map<string, string>; aliasOwners: Map<string, string>
}): Plan {
  const plan: Plan = { productAliases: [], codeUpserts: [], pharmacyAliases: [], skipped: [], appliedKeys: [] }
  const byId = new Map(o.products.map(p => [p.id, { ...p, aliases: [...p.aliases] }]))
  const owner = new Map<string, string>()
  for (const p of byId.values()) for (const t of [p.code, p.name, ...(p.pack ? [`${p.name} ${p.pack}`] : []), ...p.aliases]) owner.set(norm(t), p.id)
  for (const pick of o.productPicks) {
    const p = byId.get(pick.productId)
    if (!p) { plan.skipped.push(`${pick.name}: product not found`); continue }
    const before = plan.skipped.length
    const add: string[] = []
    for (const t of [pick.name, pick.code]) {
      const k = norm(t)
      if (!k) continue
      const has = owner.get(k)
      if (has && has !== p.id) { plan.skipped.push(`“${t}” already belongs to another product`); continue }
      if (!has) { add.push(t); owner.set(k, p.id); p.aliases.push(t) }
    }
    if (add.length) plan.productAliases.push({ productId: p.id, aliases: add })
    if (pick.key && plan.skipped.length === before) plan.appliedKeys.push(pick.key)
  }
  const owners = new Map(o.otherCodeOwners)   // normalised code -> pharmacy id already holding it for this distributor
  const hasCode = new Map(o.codeRows.map(r => [r.pharmacy_id, normCode(r.distributor_code)]))
  const aliasOwners = new Map(o.aliasOwners)
  for (const pick of o.chemistPicks) {
    const before = plan.skipped.length
    const code = trailingCode(pick.raw)
    if (code) {
      const holder = owners.get(code)
      const mine = hasCode.get(pick.pharmacyId)
      if (holder && holder !== pick.pharmacyId) plan.skipped.push(`code ${code} already belongs to another chemist`)
      else if (mine && mine !== code) plan.skipped.push(`this chemist already has distributor code ${mine}; ${code} was not added`)
      else if (!mine) { plan.codeUpserts.push({ pharmacyId: pick.pharmacyId, code }); owners.set(code, pick.pharmacyId); hasCode.set(pick.pharmacyId, code) }
    }
    const alias = stripCode(pick.raw), nk = normName(alias)
    if (nk && !aliasOwners.has(nk)) { plan.pharmacyAliases.push({ pharmacyId: pick.pharmacyId, alias, normalized: nk }); aliasOwners.set(nk, pick.pharmacyId) }
    if (pick.key && plan.skipped.length === before) plan.appliedKeys.push(pick.key)
  }
  return plan
}
