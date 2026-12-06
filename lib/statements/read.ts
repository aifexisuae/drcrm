import 'server-only'
import ExcelJS from 'exceljs'
import { parseCsv } from './parse'
import { liftHeadingRows } from './headings'

export const MAX_ROWS = 50_000

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function plain(v: any): unknown {
  if (v === null || v === undefined) return ''
  if (v instanceof Date) return v
  if (typeof v === 'object') {
    if ('result' in v) return plain(v.result)                           // formula
    if ('richText' in v) return v.richText.map((t: { text: string }) => t.text).join('')
    if ('text' in v) return v.text                                      // hyperlink
    if ('error' in v) return ''
  }
  return v
}

export type FileKind = 'csv' | 'xlsx' | 'pdf' | 'unsupported'
export function kindOf(filename: string): FileKind {
  const e = filename.toLowerCase().split('.').pop() ?? ''
  if (e === 'csv' || e === 'txt') return 'csv'
  if (e === 'xlsx' || e === 'xlsm') return 'xlsx'
  if (e === 'pdf') return 'pdf'
  return 'unsupported'
}

/** Returns every row of the first sheet that has data (xlsx) or of the file (csv) as plain values. */
export async function readTable(buf: Buffer, filename: string): Promise<unknown[][]> {
  return liftHeadingRows(await readRaw(buf, filename))
}

async function readRaw(buf: Buffer, filename: string): Promise<unknown[][]> {
  const kind = kindOf(filename)
  if (kind === 'csv') return parseCsv(buf.toString('utf8')).slice(0, MAX_ROWS)
  if (kind !== 'xlsx') throw new Error('This file type cannot be read yet.')
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buf as unknown as ArrayBuffer)
  // Templates start with an instruction tab ("Read me first"): read the first tab with data that is not one.
  const ws = wb.worksheets.find(s => s.actualRowCount > 0 && !/^\s*read\s*me/i.test(s.name)) ?? wb.worksheets.find(s => s.actualRowCount > 0)
  if (!ws) throw new Error('The workbook has no data.')
  const rows: unknown[][] = []
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    if (n > MAX_ROWS) return
    const vals = (row.values as unknown[]).slice(1).map(plain)
    // Pad skipped columns so column indexes stay aligned with the sheet.
    rows[n - 1] = Array.from({ length: vals.length }, (_, i) => (vals[i] === undefined ? '' : vals[i]))
  })
  return Array.from(rows, r => r ?? [])
}
