import { contentProblem } from '@/lib/statements/content'

/** The only kinds of supporting document we store. The stored type is chosen here from the file's real bytes, never from what the browser says. */
const KINDS: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}
export const EVIDENCE_TYPES_TEXT = 'PDF, PNG, JPG, CSV, XLSX or DOCX'

const startsWith = (b: Buffer, sig: number[]) => sig.every((x, i) => b[i] === x)

/** Checks the real content of a supporting document. Returns the content type to store it under, or a plain-language problem. */
export function checkEvidence(filename: string, buf: Buffer): { ok: true; contentType: string } | { ok: false; problem: string } {
  const ext = (filename.split('.').pop() ?? '').toLowerCase()
  const type = KINDS[ext]
  if (!type) return { ok: false, problem: `This file type is not accepted. Attach a ${EVIDENCE_TYPES_TEXT} file.` }
  const bad = { ok: false as const, problem: `This file does not look like a real .${ext} file and was not accepted.` }
  if (ext === 'pdf') return startsWith(buf, [0x25, 0x50, 0x44, 0x46]) ? { ok: true, contentType: type } : bad
  if (ext === 'png') return startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ? { ok: true, contentType: type } : bad
  if (ext === 'jpg' || ext === 'jpeg') return startsWith(buf, [0xff, 0xd8, 0xff]) ? { ok: true, contentType: type } : bad
  if (ext === 'xlsx' || ext === 'docx') {
    if (!startsWith(buf, [0x50, 0x4b, 0x03, 0x04])) return bad
    const p = contentProblem(filename, buf)
    return p ? { ok: false, problem: p } : { ok: true, contentType: type }
  }
  // csv: plain text only. No binary bytes, and nothing that looks like a web page or SVG.
  const head = buf.subarray(0, 4096)
  if (head.includes(0)) return bad
  if (/^\s*(<!doctype|<html|<svg|<script|<\?xml|<head|<body)/i.test(head.toString('utf8').replace(/^\uFEFF/, ''))) return bad
  return { ok: true, contentType: type }
}
