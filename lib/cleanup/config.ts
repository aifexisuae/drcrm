export type Kind = 'chemist' | 'doctor' | 'distributor'
export const KINDS: Kind[] = ['chemist', 'doctor', 'distributor']
export const KIND = {
  chemist: { table: 'pharmacies', label: 'Chemists', one: 'chemist', perm: 'pharmacies.manage', withText: 'Their aliases, distributor links, distributor names and doctor links are removed too.' },
  doctor: { table: 'doctors', label: 'Doctors', one: 'doctor', perm: 'doctors.manage', withText: 'Their doctor–chemist links are removed too.' },
  distributor: { table: 'distributors', label: 'Distributors', one: 'distributor', perm: 'distributors.manage', withText: 'Their chemist links, chemist names and expected-statement entries are removed too.' },
} as const
export const MAX_BATCH = 500
export const PAGE_SIZE = 100
export const CANDIDATE_CAP = 5000

export type Params = Record<string, string>
export const isKind = (v: unknown): v is Kind => v === 'chemist' || v === 'doctor' || v === 'distributor'

/** A search term safe to place inside a PostgREST or() filter. */
export const term = (v: string | undefined, max = 80) => String(v ?? '').trim().replace(/[%,()*\\_]/g, ' ').replace(/\s+/g, ' ').slice(0, max)

export type Usage = { id: string; source: string; n: number; blocks: boolean }
export type Row = { id: string; cells: string[]; active: boolean; blocked: boolean; usedBy: string }

/** "135 sale lines, 2 doctor links" from a record's usage rows. */
export const usedByText = (u: Usage[]) => u.length ? u.map(x => `${x.n.toLocaleString('en-IN')} ${x.source}`).join(', ') : 'Nothing'
export const isBlocked = (u: Usage[]) => u.some(x => x.blocks)
