import { kindOf } from './read'

const u32 = (b: Buffer, o: number) => b.readUInt32LE(o)
const MAX_UNPACKED = 250 * 1024 * 1024   // what a workbook may expand to
const MAX_RATIO = 150                    // a normal workbook compresses far less than this; a zip bomb far more
const RISKY_PART = /(^|\/)(vbaProject\.bin|activeX\/|embeddings\/)|\.(exe|dll|bat|cmd|js|vbs|ps1|scr)$/i

/** Reads the zip directory without unpacking anything. Returns a problem text, or null when it looks like an ordinary workbook. */
function zipProblem(buf: Buffer): string | null {
  const tail = Math.max(0, buf.length - 65557)
  let e = -1
  for (let i = buf.length - 22; i >= tail; i--) if (u32(buf, i) === 0x06054b50) { e = i; break }
  if (e < 0) return 'This workbook is damaged (no zip directory).'
  const n = buf.readUInt16LE(e + 10)
  let p = u32(buf, e + 16)
  let packed = 0, unpacked = 0
  for (let i = 0; i < n; i++) {
    if (p + 46 > buf.length || u32(buf, p) !== 0x02014b50) return 'This workbook is damaged (bad zip directory).'
    const flags = buf.readUInt16LE(p + 8)
    const cs = u32(buf, p + 20), us = u32(buf, p + 24)
    const nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32)
    const name = buf.toString('utf8', p + 46, p + 46 + nl)
    if (flags & 1) return 'This workbook is password protected. Remove the password and upload it again.'
    if (RISKY_PART.test(name)) return 'This workbook contains macros or embedded programs, which are not accepted. Save a plain .xlsx copy with values only.'
    packed += cs; unpacked += us
    if (unpacked > MAX_UNPACKED) return 'This workbook expands to an unusual size and was not accepted. Split it into smaller files.'
    p += 46 + nl + el + cl
  }
  if (packed > 0 && unpacked / packed > MAX_RATIO && unpacked > 20 * 1024 * 1024) return 'This workbook expands to an unusual size and was not accepted. Split it into smaller files.'
  return null
}

/** Checks that the bytes really are what the file name says. Returns a plain-language problem, or null when the file may go on. */
export function contentProblem(filename: string, buf: Buffer): string | null {
  const kind = kindOf(filename)
  const head = buf.subarray(0, 8)
  if (kind === 'pdf') {
    if (!buf.subarray(0, 1024).includes('%PDF-')) return 'This file is named .pdf but is not a PDF.'
    return null
  }
  if (kind === 'xlsx') {
    if (head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) return 'This is an old Excel file (.xls). Open it in Excel, choose Save As, and pick .xlsx.'
    if (!(head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04)) return 'This file is named .xlsx but is not an Excel workbook.'
    return zipProblem(buf)
  }
  if (kind === 'csv') {
    const lead = buf.subarray(0, 4)
    // Excel's "Unicode Text" and some exports save as UTF-16, which is full of zero bytes but is a text file. The reader needs UTF-8.
    if ((lead[0] === 0xff && lead[1] === 0xfe) || (lead[0] === 0xfe && lead[1] === 0xff)) return 'This text file is saved as UTF-16. In Excel choose Save As, then “CSV UTF-8”, and upload that.'
    // A real workbook or PDF that only has the wrong extension: say what it is instead of calling it binary.
    if (lead[0] === 0x50 && lead[1] === 0x4b && lead[2] === 0x03 && lead[3] === 0x04) return 'This is an Excel workbook named .csv. Rename it to .xlsx and upload it again.'
    if (buf.subarray(0, 5).toString() === '%PDF-') return 'This is a PDF named .csv. Rename it to .pdf and upload it again.'
    const looksBinary = (lead[0] === 0x4d && lead[1] === 0x5a) || (lead[0] === 0x50 && lead[1] === 0x4b) || (lead[0] === 0x7f && lead[1] === 0x45) || buf.subarray(0, 5).toString() === '%PDF-'
    if (looksBinary || buf.subarray(0, 65536).includes(0)) return 'This file is named .csv but is not a text file.'
    return null
  }
  return 'Upload a CSV, XLSX or PDF file.'
}
