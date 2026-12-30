// Safety checks for bulk import: does the uploaded file look like the kind the person chose? (pure, no database)
import { SPECS, type Kind } from './rows'
import { normalizeName } from '../forms'

export const KIND_LABEL: Record<Kind, string> = {
  doctors: 'Doctors', hqs: 'HQ / Cities', territories: 'Areas', mrs: 'MRs', productmrs: 'MR to Product links', doctormrs: 'Doctor to MR links', mrtargets: 'MR targets', pharmacies: 'Chemists', distributors: 'Distributors',
  products: 'Products and prices', chemistcodes: 'Chemist codes', mappings: 'Mappings',
}

const KINDS = Object.keys(SPECS) as Kind[]
const short = (label: string) => label.replace(/\s*\(.*$/, '')

/** The spec columns of `kind` that appear among the header cells. */
function matched(kind: Kind, cells: string[]): string[] {
  return SPECS[kind].columns.filter(c => {
    const syn = c.synonyms.map(normalizeName)
    return cells.some(x => syn.includes(x) || syn.some(y => x.startsWith(y + ' ')))
  }).map(c => short(c.label))
}

/** For every kind, the columns found in the best-matching header row (first 15 rows). */
export function headerMatches(table: unknown[][]): Record<Kind, string[]> {
  const out = {} as Record<Kind, string[]>
  for (const k of KINDS) {
    let best: string[] = []
    for (let i = 0; i < Math.min(table.length, 15); i++) {
      const cells = (table[i] ?? []).map(c => normalizeName(String(c ?? ''))).filter(Boolean)
      const m = matched(k, cells)
      if (m.length > best.length) best = m
    }
    out[k] = best
  }
  return out
}

/** Kinds a file name points to ("doctors-template.xlsx" -> doctors). Empty when the name says nothing. */
export function kindsInFileName(fileName: string): Kind[] {
  const n = ` ${normalizeName(fileName.replace(/\.[^.]+$/, ''))} `
  const out: Kind[] = []
  if (/ (doctor|doctors|dr|drs) /.test(n) || /doctor/.test(n)) out.push('doctors')
  if (/ hq /.test(n) || /cities| city /.test(n)) out.push('hqs')
  if (/territor/.test(n)) out.push('territories')
  if (/target/.test(n) && /mr/.test(n)) out.push('mrtargets')
  if (/product.*mr|mr.*product/.test(n)) out.push('productmrs')
  else if (/doctor.*mr|dr.*mr/.test(n)) out.push('doctormrs')
  else if (/ mrs? /.test(n) || /medical rep/.test(n)) out.push('mrs')
  if (/distributor|stockist/.test(n)) out.push('distributors')
  if (/mapping/.test(n)) out.push('mappings')
  if (/product|price/.test(n)) out.push('products')
  if (/chemist|pharmac/.test(n)) { if (/ code/.test(n)) out.push('chemistcodes'); else out.push('pharmacies', 'chemistcodes') }
  return out
}

export type Guard = { block?: string; warnings: string[] }

/**
 * block: the columns clearly belong to another kind (nothing may be imported).
 * warnings: softer doubts (file name, or a close call) that need the person's tick before importing.
 */
export function checkFileMatchesKind(kind: Kind, table: unknown[][], fileName: string): Guard {
  const warnings: string[] = []
  const found = headerMatches(table)
  const mine = found[kind].length
  let best: Kind = kind
  for (const k of KINDS) if (k !== kind && found[k].length > found[best].length) best = k
  const other = best === kind ? 0 : found[best].length
  if (best !== kind && other >= 3 && other >= mine + 2) {
    return { warnings, block: `This file looks like ${KIND_LABEL[best]} (it has the columns ${found[best].join(', ')}), but you chose ${KIND_LABEL[kind]}. Nothing was saved. Change “What are you importing?” to ${KIND_LABEL[best]}, or upload the right file.` }
  }
  if (best !== kind && other >= 3 && other === mine + 1) {
    warnings.push(`The columns in this file fit ${KIND_LABEL[best]} a little better than ${KIND_LABEL[kind]}. Check that you chose the right type.`)
  }
  const named = kindsInFileName(fileName)
  if (named.length && !named.includes(kind)) {
    warnings.push(`The file name “${fileName}” says ${named.map(k => KIND_LABEL[k]).join(' / ')}, but you chose ${KIND_LABEL[kind]}.`)
  }
  return { warnings }
}

/** A few rows to show before importing: only the columns that have something in them. */
export function sampleRows(kind: Kind, rows: { v: Record<string, string> }[], n = 3): { cols: string[]; rows: string[][] } {
  const head = rows.slice(0, n)
  const spec = SPECS[kind].columns.filter(c => head.some(r => (r.v[c.key] ?? '') !== ''))
  return { cols: spec.map(c => short(c.label)), rows: head.map(r => spec.map(c => r.v[c.key] ?? '')) }
}
