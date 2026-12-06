// Some distributors print the chemist as a heading row ("Ganesh Pharma, Mysore") with that chemist's products listed under it, and no chemist column.
// This turns that layout into an ordinary table by adding a "Chemist" column filled from the heading above each row. Pure, so it can be unit tested.
import { autoMap, normHeader } from './parse'
import { autoMapSs, detectSsHeader } from './stocksale'

const cellText = (v: unknown) => (v === null || v === undefined ? '' : v instanceof Date ? 'date' : String(v).trim())
const TOTAL = /^(grand\s+total|sub\s*-?\s*total|total)s?\s*:?$/i
const NUMERIC = /^[\s\d.,()\-+]+$/

/** Returns the rows unchanged unless the file has a header row, no chemist column and heading rows between the product rows. */
export function liftHeadingRows(rows: unknown[][]): unknown[][] {
  const str = rows.map(r => r.map(cellText))
  const hdr = detectSsHeader(str)
  if (hdr < 0) return rows
  const headers = str[hdr]
  if (autoMapSs(headers).pharmacy_name !== undefined || autoMap(headers).pharmacy_name !== undefined) return rows
  if (headers.some(h => /chemist|pharmacy|customer|party|retailer/.test(normHeader(h)))) return rows
  const isHeading = (r: string[]) => {
    const filled = r.map((c, i) => [c, i] as const).filter(([c]) => c !== '')
    return filled.length === 1 && filled[0][1] <= 1 && !NUMERIC.test(filled[0][0]) && !TOTAL.test(filled[0][0])
  }
  const isData = (r: string[]) => r.filter(c => c !== '').length >= 3
  let headings = 0
  for (let i = hdr + 1; i < str.length; i++) if (isHeading(str[i]) && str.slice(i + 1).some(isData)) headings++
  if (headings < 1) return rows
  const out: unknown[][] = rows.slice(0, hdr)
  out.push(['Chemist', ...rows[hdr]])
  let cur = ''
  for (let i = hdr + 1; i < rows.length; i++) {
    const s = str[i]
    if (s.every(c => c === '')) { out.push([]); continue }
    if (isHeading(s)) { cur = s.find(c => c !== '') as string; continue }
    const first = s.find(c => c !== '') ?? ''
    if (TOTAL.test(first) && !isData(s)) continue
    out.push([cur, ...rows[i]])
  }
  return out
}
