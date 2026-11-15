// Works out the column mapping for a tabular statement without a person: what this distributor confirmed last time, otherwise recognised headings.
// The same rule the screen uses, so an unattended import reads a file exactly as the person would have seen it pre-filled.
import { FIELD_LABEL, autoMap, detectHeaderRow, mapFromSaved, missingRequired, normHeader, type ColumnMap, type DateOrder, type SavedMap } from './parse'
import { SS_LABEL, autoMapSs, detectSsHeader, missingSs, type SsBasis, type SsField, type SsMap } from './stocksale'

export type Mapping = { headerIdx: number; map: ColumnMap; ssMap: SsMap; order: DateOrder; missing: string[] }

export function buildMapping(o: { stock: boolean; basis: SsBasis; rows: string[][]; statementMap: unknown }): Mapping {
  const { stock, rows } = o
  const saved = (o.statementMap ?? null) as (SavedMap & { ss?: { headers: Record<string, string> } }) | null
  const order = ((saved?.dateOrder ?? 'dmy') as DateOrder)
  const headerIdx = stock ? detectSsHeader(rows) : detectHeaderRow(rows)
  if (headerIdx < 0) return { headerIdx, map: {}, ssMap: {}, order, missing: ['a header row'] }
  const headers = rows[headerIdx]
  if (stock) {
    const norm = headers.map(normHeader)
    const savedSs: SsMap = {}
    for (const [fld, h] of Object.entries(saved?.ss?.headers ?? {})) { const i = norm.indexOf(normHeader(h)); if (i >= 0) savedSs[fld as SsField] = i }
    const ssMap = { ...autoMapSs(headers), ...savedSs }
    return { headerIdx, map: {}, ssMap, order, missing: missingSs(ssMap, o.basis).map(f => SS_LABEL[f]) }
  }
  const map = { ...autoMap(headers), ...mapFromSaved(headers, saved) }
  return { headerIdx, map, ssMap: {}, order, missing: missingRequired(map).map(f => FIELD_LABEL[f]) }
}
