/** Pure planning for "re-upload an edited download": what changes for an existing chemist, and for an existing MR link. Empty cells never wipe a value. */

export type ChemistNow = { id: string; code: string; registered_name: string; trading_name: string | null; address: string | null; city: string | null; tax_id_type: string | null; tax_id: string | null }
export type ChemistCells = { registered_name: string; trading_name: string; address: string; city: string; tax_id_type: string; tax_id: string }

/** Fields of an existing chemist that the file changes. Blank cells are left as they are. Empty object = nothing to change. */
export function chemistPatch(now: ChemistNow, v: ChemistCells): Record<string, string | null> {
  const p: Record<string, string | null> = {}
  const put = (k: 'registered_name' | 'trading_name' | 'address' | 'city', val: string) => { const t = val.replace(/\s+/g, ' ').trim(); if (t && t !== (now[k] ?? '')) p[k] = t }
  put('registered_name', v.registered_name); put('trading_name', v.trading_name); put('address', v.address); put('city', v.city)
  const tid = v.tax_id.trim()
  if (tid) {
    const tt = (v.tax_id_type.trim() || now.tax_id_type || 'TAX')
    if (tid !== (now.tax_id ?? '')) p.tax_id = tid
    if (tt !== (now.tax_id_type ?? '') && (p.tax_id || now.tax_id)) p.tax_id_type = tt
  }
  return p
}

export type LinkNow = { id: string; valid_to: string | null }
/** An existing link only changes when the file gives a different end date. A blank end date leaves it as it is. */
export function linkEndChange(now: LinkNow, validTo: string | null): { change: boolean; valid_to: string | null } {
  if (!validTo) return { change: false, valid_to: now.valid_to }
  return { change: validTo !== now.valid_to, valid_to: validTo }
}
