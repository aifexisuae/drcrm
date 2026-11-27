/** "*" is a wildcard and "|" separates alternatives; case-insensitive. A blank pattern matches anything. Pure, so the browser can use it too. */
export function globMatch(pattern: string | null | undefined, text: string | null | undefined): boolean {
  const p = (pattern ?? '').trim()
  if (!p) return true
  const t = (text ?? '').toLowerCase()
  return p.split('|').map(s => s.trim().toLowerCase()).filter(Boolean).some(alt => {
    const re = new RegExp('^' + alt.replace(/[.+?^${}()[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$')
    // a pattern without any * also matches when it is contained in the text, which is what people usually mean by "contains"
    return re.test(t) || (!alt.includes('*') && t.includes(alt))
  })
}

export type UploadDefault = {
  id: string; pattern: string; distributor_id: string | null; kind: 'invoice' | 'stock_sale'; value_basis: 'ptr' | 'nrv' | 'statement'
  period_mode: 'previous_month' | 'current_month' | 'from_filename' | 'from_content' | 'from_received_month'; autonomy: 'stage' | 'read' | 'extract'; allow_ai: boolean; position: number
}

/** The first of a person's defaults (lowest position first) whose pattern fits the file name, or null. */
export function pickDefault<T extends { pattern: string; position: number }>(defs: T[], filename: string): T | null {
  return [...defs].sort((a, b) => a.position - b.position).find(d => globMatch(d.pattern, filename)) ?? null
}

/** A pattern suggested from a file name: the leading letters up to the first separator or digit, plus "*". "ABC_Distributors_Oct-2026.pdf" gives "ABC*". */
export function suggestPattern(filename: string): string {
  const base = filename.replace(/\.[A-Za-z0-9]+$/, '')
  const lead = /^[A-Za-z]{3,}/.exec(base)?.[0]
  return lead ? `${lead}*` : base.slice(0, 40)
}
