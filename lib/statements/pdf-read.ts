import 'server-only'
import { extractText, getDocumentProxy } from 'unpdf'
import { itemsToRows, type PdfItem } from './grid'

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
