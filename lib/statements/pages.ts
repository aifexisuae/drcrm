import 'server-only'
import { PDFDocument } from 'pdf-lib'
import { runAI } from '@/lib/ai/router'
import { mapPool } from '@/lib/parallel'
import { parseAiRows } from '@/lib/statements/pdf'
import type { URow } from '@/lib/statements/unified'
import { PAGES_SYSTEM, crossCheck, doubtPrompt, halve, pageRanges, readPrompt, type CrossCheck } from '@/lib/statements/vision'

/** The PDF cut into short PDFs of a few pages each, so every call pays for its own pages only. */
export async function splitPdf(buf: Buffer, per = 3, ranges?: { from: number; to: number }[]): Promise<{ from: number; to: number; base64: string }[]> {
  const src = await PDFDocument.load(buf, { ignoreEncryption: false })
  const total = src.getPageCount()
  const out: { from: number; to: number; base64: string }[] = []
  for (const r of ranges ?? pageRanges(total, per)) {
    const doc = await PDFDocument.create()
    const pages = await doc.copyPages(src, Array.from({ length: r.to - r.from + 1 }, (_, i) => r.from - 1 + i))
    pages.forEach(p => doc.addPage(p))
    out.push({ ...r, base64: Buffer.from(await doc.save()).toString('base64') })
  }
  return out
}

export type PagesResult = { ok: true; rows: URow[]; check: CrossCheck; batches: number; model: string } | { ok: false; why: string }

/**
 * Reads the statement from its page images with a model that can look at PDF pages, proves every figure against the PDF text, and goes back to the pages once for
 * the rows that could not be proven. Returns not-ok (with the reason) when no such model could be used, so the caller can fall back to reading the text.
 */
export async function readByPages(o: { buf: Buffer; proofText: string; orgId: string; userId: string | null; fileId: string; deadline: number }): Promise<PagesResult> {
  let parts: Awaited<ReturnType<typeof splitPdf>>
  try { parts = await splitPdf(o.buf) } catch (e) { return { ok: false, why: 'The PDF pages could not be split: ' + (e as Error).message.slice(0, 100) } }
  if (!parts.length) return { ok: false, why: 'The PDF has no pages' }
  const asked = (prompt: string, p: typeof parts[number], note: string) => runAI({
    orgId: o.orgId, userId: o.userId, purpose: 'statement_pages', light: true, deadline: o.deadline, minOutputTokens: 16000, pdfPages: p.to - p.from + 1, context: { fileId: o.fileId, note },
    messages: [{ role: 'system', content: PAGES_SYSTEM }, { role: 'user', content: prompt, pdf: { base64: p.base64 } }],
  })
  // Each batch is read; one whose reply was cut off by the output limit is split in halves and read again, so no line is ever lost silently.
  let todo = parts
  const got: { part: typeof parts[number]; text: string; model: string }[] = []
  for (let round = 0; todo.length; round++) {
    const results = await mapPool(todo, 3, p => asked(readPrompt(p.to - p.from + 1), p, `pages ${p.from}-${p.to} of ${parts[parts.length - 1].to}${round ? ' (smaller batch, the first reply was cut off)' : ''}`))
    const again: { from: number; to: number }[] = []
    for (let i = 0; i < results.length; i++) {
      const r = results[i], p = todo[i]
      if (!r.ok) {
        const why = r.trail.map(t => `${t.label}: ${t.outcome}${t.detail ? ' (' + t.detail + ')' : ''}`).join('; ') || 'no model available'
        // Part of the file read and part not would leave a statement with missing pages, so the whole read is abandoned and the text reader takes over.
        return { ok: false, why: why.slice(0, 250) }
      }
      if (r.truncated) {
        const halves = halve(p)
        if (!halves) return { ok: false, why: `Page ${p.from} has more lines than one reply can hold, so it could not be read completely` }
        again.push(...halves)
      } else got.push({ part: p, text: r.text ?? '', model: r.model ?? '' })
    }
    if (again.length && round >= 4) return { ok: false, why: 'Replies kept being cut off, so the pages could not be read completely' }
    try { todo = again.length ? await splitPdf(o.buf, 1, again) : [] } catch (e) { return { ok: false, why: 'The PDF pages could not be split: ' + (e as Error).message.slice(0, 100) } }
  }
  got.sort((x, y) => x.part.from - y.part.from)
  parts = got.map(g => g.part)
  const batchOf = new Map<URow, number>()
  const rows: URow[] = []
  got.forEach((g, i) => { for (const row of parseAiRows(g.text) as unknown as URow[]) { batchOf.set(row, i); rows.push(row) } })
  if (!rows.length) return { ok: false, why: 'The page reader found no sales lines' }

  const reask = async (doubtful: URow[]) => {
    const byBatch = new Map<number, URow[]>()
    for (const d of doubtful) byBatch.set(batchOf.get(d) ?? 0, [...(byBatch.get(batchOf.get(d) ?? 0) ?? []), d])
    const out = await mapPool([...byBatch.entries()], 3, async ([i, list]) => {
      const r = await asked(doubtPrompt(list), parts[i], `re-check ${list.length} row(s), pages ${parts[i].from}-${parts[i].to}`)
      return r.ok ? (parseAiRows(r.text ?? '') as unknown as URow[]) : []
    })
    return out.flat()
  }
  const check = await crossCheck(rows, o.proofText, reask)
  return { ok: true, rows: check.ok, check, batches: parts.length, model: got[0]?.model ?? '' }
}
