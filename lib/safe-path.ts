/** A redirect target is accepted only when it is a path on this site. Anything else (another host, a backslash trick, control characters) becomes the fallback. */
export function safePath(raw: string | null | undefined, fallback = '/'): string {
  if (!raw || raw.length > 2000) return fallback
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return fallback
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) return fallback
  try { if (new URL(raw, 'http://site.invalid').host !== 'site.invalid') return fallback } catch { return fallback }
  return raw
}
