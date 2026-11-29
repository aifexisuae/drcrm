/** Turns the agent's long "Nothing was imported. N product(s) are not in the product list…" text into a short headline and a small table. Anything it does not recognise is left as plain text. */
export type NoteRow = { item: string; match?: string; pct?: number; detail?: string }
export type Note = { title: string; intro: string; rows: NoteRow[]; tail: string[] }

function readSuggestions(text: string): { item: string; match: string; pct?: number; detail: string }[] | null {
  const out: { item: string; match: string; pct?: number; detail: string }[] = []
  let i = 0
  while (i < text.length) {
    const arrow = text.indexOf(' → maybe ', i)
    if (arrow < 0) break
    const item = text.slice(i, arrow).replace(/^;\s*/, '').trim()
    let j = arrow + ' → maybe '.length
    const open = text.indexOf(' (', j)
    if (open < 0) return null
    const match = text.slice(j, open).trim()
    let depth = 0, k = open + 1
    for (; k < text.length; k++) { if (text[k] === '(') depth++; else if (text[k] === ')') { depth--; if (depth === 0) break } }
    if (depth !== 0) return null
    const detail = text.slice(open + 2, k)
    const m = /match score ([\d.]+)\/100/.exec(detail) ?? /Score ([\d.]+)/.exec(detail)
    out.push({ item, match, pct: m ? Math.round(Number(m[1])) : undefined, detail })
    i = k + 1
    while (text[i] === ';' || text[i] === ' ' || text[i] === '.') i++
  }
  return out.length ? out : null
}

export function parseNote(reason: string | null | undefined): Note | null {
  if (!reason) return null
  const m = /^Nothing was imported\.\s+(\d+) product\(s\) are not in the product list:\s*(.*?)\.\s+(Suggested matches[^:]*:\s*(.*?)\.\s+)?(No price is in force[^]*?\.\s+)?Add or import them/s.exec(reason)
  if (!m) return null
  const n = Number(m[1])
  const items = m[2].split(/,\s+(?=[A-Za-z0-9]+\s)/).map(s => s.trim()).filter(Boolean)
  const sug = m[4] ? readSuggestions(m[4] + ' ') ?? [] : []
  const rows: NoteRow[] = items.filter(s => s !== '…').map(item => {
    const hit = sug.find(x => x.item === item)
    return hit ? { item, match: hit.match, pct: hit.pct, detail: hit.detail } : { item }
  })
  const tail = [m[5]?.trim()].filter(Boolean) as string[]
  return { title: 'Nothing was imported', intro: `${n} product${n === 1 ? '' : 's'} on the statement ${n === 1 ? 'is' : 'are'} not in your product list.`, rows, tail }
}
