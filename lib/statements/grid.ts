// Turns the positioned text of a PDF page into rows of cells, so a column is a column and "2" and "SLC FACE WASH" are never glued together.
// Pure (no framework imports) so it can be unit tested with made-up items. Works for any layout: it only looks at where text sits on the page.

export type PdfItem = { str: string; x: number; y: number; w: number; h: number }
export const CELL_SEP = ' | '

/** Rows are read top to bottom; inside a row, text closer together than a column gap is one cell. */
export function itemsToRows(items: PdfItem[]): string[] {
  const its = items.filter(i => i.str.trim() !== '' || i.w > 0).map(i => ({ ...i }))
  if (!its.length) return []
  // top of page first (PDF y grows upwards)
  its.sort((a, b) => b.y - a.y || a.x - b.x)
  const lines: PdfItem[][] = []
  for (const it of its) {
    const last = lines[lines.length - 1]
    const tol = Math.max(2, (it.h || 8) * 0.45)
    if (last && Math.abs(last[0].y - it.y) <= tol) last.push(it)
    else lines.push([it])
  }
  const out: string[] = []
  for (const line of lines) {
    line.sort((a, b) => a.x - b.x)
    const cells: string[] = []
    let cur = ''
    let prevEnd = -Infinity
    for (const it of line) {
      const gap = it.x - prevEnd
      const h = it.h || 8
      if (cur && gap > h * 0.9) { cells.push(cur.trim()); cur = '' }
      else if (cur && gap > h * 0.15 && !/^\s/.test(it.str) && !/\s$/.test(cur)) cur += ' '
      cur += it.str
      prevEnd = it.x + it.w
    }
    if (cur.trim()) cells.push(cur.trim())
    const row = cells.filter(Boolean).join(CELL_SEP)
    if (row) out.push(row)
  }
  return out
}
