import { when } from '@/lib/format'

/** "Version 3 · last changed 13 Dec 2026, 05:00". Shown on master-data screens so people can see the record has moved on. */
export function VersionNote({ version, at }: { version?: number | null; at?: string | null }) {
  if (!version) return null
  return <p className="sub" style={{ margin: '2px 0 10px' }}>Version {version}{at ? ` · last changed ${when(at)}` : ''}</p>
}
