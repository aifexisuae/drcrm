// Where a handled file goes. Pure decisions, tested on their own; the connectors and the storage do the moving.
export type FileCfg = { move_processed?: string; move_review?: string; month_folders?: boolean }
export type Dest = 'processed' | 'review'

/**
 * A file is moved only once the app holds a copy of it. Stored, staged, read, extracted and already-had files go to the processed folder.
 * A file that needs a person to look goes to the review folder, if one is set. A file with no copy in the app (no rule, no period) stays,
 * because the agent would otherwise lose it and "retry" could not fetch it again.
 */
export function moveDestination(status: string, hasCopy: boolean, cfg: FileCfg): Dest | null {
  if (!hasCopy) return null
  if (['staged', 'read', 'extracted', 'duplicate'].includes(status)) return cfg.move_processed ? 'processed' : null
  if (status === 'needs_review') return cfg.move_review ? 'review' : null
  return null
}

export const folderFor = (cfg: FileCfg, dest: Dest) => (dest === 'processed' ? cfg.move_processed : cfg.move_review) || ''

/** "2026-10" from a period start, used for month sub-folders. */
export const monthOf = (periodStart: string | null | undefined, now = new Date()) => /^\d{4}-\d{2}/.test(periodStart ?? '') ? (periodStart as string).slice(0, 7) : now.toISOString().slice(0, 7)

/** Joins folder parts with single slashes. */
export const joinPath = (...parts: string[]) => parts.filter(Boolean).join('/').replace(/\/{2,}/g, '/')

/** A name that is not in `taken`: "a.pdf" then "a (2).pdf", "a (3).pdf", … */
export function uniqueName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : ''
  for (let i = 2; i < 1000; i++) { const n = `${stem} (${i})${ext}`; if (!taken.has(n)) return n }
  return `${stem} (${Date.now()})${ext}`
}

/** The new storage path for a file the app holds: <org>/<dest>/<month>/<sha16>/<name>. The last two parts of the old path are kept. */
export function filedPath(oldPath: string, dest: Dest, month: string): string | null {
  const parts = oldPath.split('/')
  if (parts.length < 3) return null
  const [org, ...rest] = parts
  const tail = rest.slice(-2)
  return `${org}/${dest}/${month}/${tail.join('/')}`
}
