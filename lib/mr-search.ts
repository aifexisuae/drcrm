export type MrOption = { id: string; code: string; name: string; hqs: string[] }

/** Words typed in the box must each appear in the MR's code, name or HQ / City (any case). Best matches first: code starts with the text, then name starts with it. */
export function searchMrs(all: MrOption[], text: string, limit = 8): MrOption[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return all.slice(0, limit)
  const rank = (m: MrOption) => {
    const code = m.code.toLowerCase(), name = m.name.toLowerCase()
    const t = words.join(' ')
    return code === t ? 0 : code.startsWith(t) ? 1 : name.startsWith(t) ? 2 : name.split(/\s+/).some(w => w.startsWith(words[0])) ? 3 : 4
  }
  return all
    .filter(m => { const hay = `${m.code} ${m.name} ${m.hqs.join(' ')}`.toLowerCase(); return words.every(w => hay.includes(w)) })
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .slice(0, limit)
}
