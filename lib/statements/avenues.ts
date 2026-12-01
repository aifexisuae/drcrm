// Avenues Pharma "Area Wise Sales Report": a PDF that stores its text column by column. It is the built-in cell layout (lib/statements/cells.ts),
// so it is read from the position of every printed cell and proved against each chemist's "Total of …" and the "Grand Total".
import { runCellProfile, cellRowsToCsv, type CellProfile, type CellRow, type Run } from './cells'

export type { Run }
export const AVENUES_PROFILE: CellProfile = {
  v: 2, type: 'cells', name: 'Avenues Pharma - Area Wise Sales Report',
  detect: ['area\\s*wise\\s*sales\\s*report', 'inv\\.?\\s*date', 'item\\s*value', 'exp\\.?\\s*date'],
  columns: [
    { field: 'sr', from: 0, to: 30 }, { field: 'code', from: 30, to: 70 }, { field: 'product', from: 70, to: 212 }, { field: 'packing', from: 212, to: 268 }, { field: 'batch', from: 268, to: 345 },
    { field: 'qty', from: 345, to: 380 }, { field: 'freeqty', from: 380, to: 405 }, { field: 'scheme', from: 405, to: 440 }, { field: 'rate', from: 440, to: 490 }, { field: 'value', from: 490, to: 545 }, { field: 'expiry', from: 545, to: 600 }, { field: 'amount', from: 600, to: 700 },
    { field: 'invoice', from: 700, to: 765 }, { field: 'date', from: 765, to: 900 },
  ],
  chemist: { pattern: '^(?<code>(?=[A-Z0-9]*\\d)[A-Z0-9]{3,12})\\s+-\\s+(?<name>.+)$', maxX: 20 },
  subtotal: '^total\\s+of\\b', grand: '^grand\\s*total',
  checks: [{ field: 'amount', from: 560, to: 760 }, { field: 'value', from: 440, to: 600, below: true }],
  valueField: 'value',
}

export function looksLikeAvenues(text: string): boolean { return AVENUES_PROFILE.detect.every(d => new RegExp(d, 'i').test(text)) }
export function parseAvenues(pages: Run[][]) { return runCellProfile(pages, AVENUES_PROFILE) }
export const avenuesToCsv = (rows: CellRow[]) => cellRowsToCsv(rows, 'value')
