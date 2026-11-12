/** Trimmed string fields from a form; empty inputs are dropped so zod `.optional()` works. */
export function fields(fd: FormData): Record<string, string> {
  const o: Record<string, string> = {}
  for (const [k, v] of fd.entries()) if (typeof v === 'string' && v.trim() !== '') o[k] = v.trim()
  return o
}

/** Lower-cased, punctuation-free, single-spaced. Used for pharmacy alias matching. */
export function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

/** Turns a database error into a sentence a user can act on. */
export function friendly(message: string, hints: Record<string, string> = {}): string {
  for (const [needle, text] of Object.entries(hints)) if (message.includes(needle)) return text
  if (message.includes('row-level security')) return 'You do not have permission to do that.'
  if (message.includes('duplicate key')) return 'That value already exists.'
  return message
}
