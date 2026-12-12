/** Is the period ready to settle? Plain counts and fixed rules, no AI. Each row says how it was worked out. */
export type Tone = 'green' | 'amber' | 'red' | 'grey'
export type ReadyRow = { key: string; label: string; pct: number | null; text: string; hint: string; tone: Tone }
export type ReadyInput = {
  expected: number; received: number                       // statements the calendar expects (not exempt) and those that arrived
  filesTotal: number; filesExtracted: number               // statement files in the period, and those fully extracted
  matchedValue: number; unmatchedValue: number             // sales value with / without a chemist found
  knownProductValue: number; noProductValue: number        // sales value with / without a product in the list
  critical: number                                         // failed statements + open conflict/duplicate exceptions
  settlementsTotal: number; settlementsMoving: number     // settlements in the period (not void), and those verified or later
}
const pct = (a: number, b: number) => (b <= 0 ? null : Math.max(0, Math.min(100, Math.round((a / b) * 1000) / 10)))
const tone = (p: number | null): Tone => (p === null ? 'grey' : p >= 100 ? 'green' : p >= 80 ? 'amber' : 'red')
const money0 = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 0 })

export function readiness(i: ReadyInput): { rows: ReadyRow[]; ready: boolean; blockers: string[] } {
  const r1 = pct(i.received, i.expected), r2 = pct(i.filesExtracted, i.filesTotal)
  const r3 = pct(i.matchedValue, i.matchedValue + i.unmatchedValue), r4 = pct(i.knownProductValue, i.knownProductValue + i.noProductValue)
  const r6 = pct(i.settlementsMoving, i.settlementsTotal)
  const rows: ReadyRow[] = [
    { key: 'receipt', label: 'Statements received', pct: r1, tone: tone(r1), text: r1 === null ? 'No schedule' : `${r1}%`, hint: r1 === null ? 'No statements are expected for this period' : `${i.received} of ${i.expected} expected statements` },
    { key: 'extraction', label: 'Data extracted', pct: r2, tone: tone(r2), text: r2 === null ? 'None yet' : `${r2}%`, hint: r2 === null ? 'No statement files in this period' : `${i.filesExtracted} of ${i.filesTotal} statement files` },
    { key: 'chemists', label: 'Chemists reconciled', pct: r3, tone: tone(r3), text: r3 === null ? 'No sales' : `${r3}%`, hint: r3 === null ? 'No sales in this period' : `${money0(i.matchedValue)} of ${money0(i.matchedValue + i.unmatchedValue)} sales value` },
    { key: 'products', label: 'Products reconciled', pct: r4, tone: tone(r4), text: r4 === null ? 'No sales' : `${r4}%`, hint: r4 === null ? 'No sales in this period' : `${money0(i.knownProductValue)} of ${money0(i.knownProductValue + i.noProductValue)} sales value` },
    { key: 'critical', label: 'Critical exceptions', pct: null, tone: i.critical === 0 ? 'green' : 'red', text: i.critical === 0 ? 'None open' : `${i.critical} open`, hint: 'Failed statements and open conflicts or duplicates. Must be 0.' },
    { key: 'approval', label: 'Approval readiness', pct: r6, tone: tone(r6), text: r6 === null ? 'No settlements' : `${i.settlementsMoving} of ${i.settlementsTotal}`, hint: 'Settlements verified or further along' },
  ]
  const blockers: string[] = []
  if (i.expected > i.received) blockers.push(`${i.expected - i.received} statement${i.expected - i.received === 1 ? '' : 's'} not received`)
  if (i.filesTotal > i.filesExtracted) blockers.push(`${i.filesTotal - i.filesExtracted} statement file${i.filesTotal - i.filesExtracted === 1 ? '' : 's'} not extracted`)
  if (i.unmatchedValue > 0) blockers.push('sales with no chemist match')
  if (i.noProductValue > 0) blockers.push('sales with products not in the list')
  if (i.critical > 0) blockers.push(`${i.critical} critical exception${i.critical === 1 ? '' : 's'}`)
  // Settlement approval itself is a later step, so it does not decide whether the sales are final.
  return { rows, ready: blockers.length === 0 && (i.expected > 0 || i.filesTotal > 0), blockers }
}
