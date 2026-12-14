// Export rows for doctors and chemists (pure). The headings are the import template's, so an exported file can be edited and uploaded again.
export const DOCTOR_HEAD = ['Doctor code', 'Name', 'Specialty', 'Territory', 'HQ / City', 'Scheme', 'Country', 'MR name', 'Cleared till (month or date)', 'MR email', 'ASM email', 'Settlement cycle (monthly or quarterly)']
export const CHEMIST_HEAD = ['Code', 'Registered name', 'Trading name', 'Address', 'City / area', 'Tax ID type', 'Tax ID', 'Aliases (separate with ;)']

export type DoctorRow = { code: string; name: string; specialty: string | null; territory: string | null; hq: string | null; scheme: string | null; country: string | null; mr_name: string | null; cleared_till: string | null; settlement_cycle?: string | null; mr_user_id: string | null; asm_user_id: string | null }
export type ChemistRow = { id: string; code: string; registered_name: string; trading_name: string | null; address: string | null; city: string | null; tax_id_type: string | null; tax_id: string | null }

export function doctorExport(docs: DoctorRow[], emailOf: Map<string, string>): unknown[][] {
  return [DOCTOR_HEAD, ...docs.map(d => [d.code, d.name, d.specialty ?? '', d.territory ?? '', d.hq ?? '', d.scheme ?? '', d.country ?? '', d.mr_name ?? '', d.cleared_till ?? '', (d.mr_user_id && emailOf.get(d.mr_user_id)) || '', (d.asm_user_id && emailOf.get(d.asm_user_id)) || '', d.settlement_cycle === 'quarterly' ? 'Quarterly' : 'Monthly'])]
}

export function chemistExport(rows: ChemistRow[], aliasesOf: Map<string, string[]>): unknown[][] {
  return [CHEMIST_HEAD, ...rows.map(c => [c.code, c.registered_name, c.trading_name ?? '', c.address ?? '', c.city ?? '', c.tax_id_type ?? '', c.tax_id ?? '', (aliasesOf.get(c.id) ?? []).join('; ')])]
}

/** File name with the date, e.g. doctors-2026-12-12.csv */
export const exportName = (what: string, d = new Date()) => `${what}-${d.toISOString().slice(0, 10)}.csv`
