import 'server-only'
import { extractText, getDocumentProxy } from 'unpdf'
import { getResolvedPDFJS } from 'unpdf'
import { itemsToRows, type PdfItem } from './grid'
import type { Run } from './avenues'

export async function pdfToText(buf: Buffer): Promise<string> {
  const pdf = await getDocumentProxy(new Uint8Array(buf))
  const { text } = await extractText(pdf, { mergePages: true })
  return Array.isArray(text) ? text.join('\n') : text
}

/** The same PDF as rows of cells ("I01893 | SLC FACE WASH 60GM | 2 | 0 | 685.72"), keeping columns apart. Page by page, top to bottom. */
export async function pdfToGrid(buf: Buffer): Promise<string[]> {
  const pdf = await getDocumentProxy(new Uint8Array(buf))
  const rows: string[] = []
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p)
    const content = await page.getTextContent()
    const items: PdfItem[] = []
    for (const it of content.items as { str?: string; transform?: number[]; width?: number; height?: number }[]) {
      if (typeof it.str !== 'string' || !it.transform) continue
      items.push({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width ?? 0, h: it.height ?? Math.abs(it.transform[3]) })
    }
    rows.push(...itemsToRows(items))
  }
  return rows
}

/** Every printed piece of text with its exact position, page by page. Unlike getTextContent this never merges neighbouring columns. */
export async function pdfToRuns(buf: Buffer): Promise<Run[][]> {
  const pdfjs = await getResolvedPDFJS()
  const OPS = (pdfjs as unknown as { OPS: Record<string, number> }).OPS
  const pdf = await getDocumentProxy(new Uint8Array(buf))
  const pages: Run[][] = []
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p)
    const ol = await page.getOperatorList()
    const runs: Run[] = []
    let x = 0, y = 0
    for (let i = 0; i < ol.fnArray.length; i++) {
      const f = ol.fnArray[i], a = ol.argsArray[i] as unknown[]
      if (f === OPS.setTextMatrix) { const m = (a[0] ?? a) as ArrayLike<number>; x = m[4]; y = m[5] }
      else if (f === OPS.showText) {
        const s = (a[0] as { unicode?: string }[]).map(g => g?.unicode ?? '').join('')
        if (s.trim() && isFinite(x) && isFinite(y)) runs.push({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, s })
      }
    }
    pages.push(runs)
  }
  return pages
}
