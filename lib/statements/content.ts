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

/** Looks at the bytes only, never at the file name. Refuses programs, old .xls files, and workbooks with macros, a password or an unusual size. Returns a plain-language problem, or null. */
export function contentProblem(_filename: string, buf: Buffer): string | null {
  const h = buf.subarray(0, 8)
  if (h[0] === 0x4d && h[1] === 0x5a) return 'This looks like a program, not a statement, and was not accepted.'
  if (h[0] === 0x7f && h[1] === 0x45 && h[2] === 0x4c && h[3] === 0x46) return 'This looks like a program, not a statement, and was not accepted.'
  if (h[0] === 0xd0 && h[1] === 0xcf && h[2] === 0x11 && h[3] === 0xe0) return 'This is an old Excel file (.xls). Open it in Excel, choose Save As, and pick .xlsx.'
  if (h[0] === 0x50 && h[1] === 0x4b && h[2] === 0x03 && h[3] === 0x04) return zipProblem(buf)
  return null
}
