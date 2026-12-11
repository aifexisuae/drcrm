'use client'
import { useState, useTransition } from 'react'
import { undoImport } from './actions'

/** Two-step undo: a click asks, a second click does it. */
export default function UndoButton({ slug, batchId, count, what }: { slug: string; batchId: string; count: number; what: string }) {
  const [ask, setAsk] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [pending, start] = useTransition()
  if (msg) return <span className={msg.ok ? 'muted' : 'flash error'} role="status">{msg.text}</span>
  if (!ask) return <button type="button" className="btn sm" onClick={() => setAsk(true)}>Undo</button>
  return (
    <span role="alertdialog" aria-label="Confirm undo">
      Delete the {count} new {what} this import created? This cannot be redone.{' '}
      <button type="button" className="btn sm" disabled={pending} onClick={() => start(async () => { const r = await undoImport(slug, batchId); setMsg({ ok: r.ok, text: r.message }) })}>{pending ? 'Working…' : 'Yes, undo the import'}</button>{' '}
      <button type="button" className="btn sm" disabled={pending} onClick={() => setAsk(false)}>Cancel</button>
    </span>
  )
}
