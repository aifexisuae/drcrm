'use client'
import { useRef, useState } from 'react'

type Cand = { id: string; code: string; name: string; score: number; why: string }
type Res = { text: string; candidates?: Cand[]; degraded?: boolean; model?: string }

function lastMonth() {
  const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1)
  return d.toISOString().slice(0, 7)
}

/** A small AI helper button placed on a record: suggest a match, explain a settlement, draft a reminder, summarise a month. */
export function AiButton({ slug, mode, id, label, copy }: { slug: string; mode: 'explain' | 'match' | 'reminder' | 'summary'; id?: string; label: string; copy?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<Res | null>(null)
  const [err, setErr] = useState('')
  const [month, setMonth] = useState(lastMonth)
  const [copied, setCopied] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  async function run() {
    setBusy(true); setErr(''); setRes(null); setCopied(false)
    try {
      const r = await fetch('/api/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slug, mode, id, month: mode === 'summary' ? month : undefined }) })
      if (!(r.headers.get('content-type') ?? '').includes('json')) throw new Error('Your session may have expired. Reload the page and sign in again.')
      const j = await r.json()
      if (!j.ok) throw new Error(j.error ?? 'Something went wrong.')
      setRes(j)
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  function use(c: Cand) {
    const card = box.current?.closest('.card')
    const sel = card?.querySelector<HTMLSelectElement>('select[name="pharmacy_id"]')
    if (sel) { sel.value = c.id; sel.dispatchEvent(new Event('change', { bubbles: true })); sel.focus() }
  }
  async function doCopy() {
    try { await navigator.clipboard.writeText(res?.text ?? ''); setCopied(true) } catch { setErr('Copy is not available here. Select the text and copy it.') }
  }

  return (
    <div ref={box} className="aihelp">
      <div className="aihelp-row">
        {mode === 'summary' && <input className="fld aimonth" type="month" value={month} onChange={e => setMonth(e.target.value)} aria-label="Month" />}
        <button type="button" className="btn aibtn sm" onClick={run} disabled={busy}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" /></svg>
          <span>{busy ? 'Working…' : label}</span>
        </button>
      </div>
      {err && <div className="flash error" role="alert">{err}</div>}
      {res && (
        <div className="airesult" role="status">
          <div className="aim-t">{res.text}</div>
          {res.candidates && res.candidates.length > 0 && (
            <ul className="aicands">
              {res.candidates.map(c => (
                <li key={c.id}><span><b>{c.name}</b> <small>({c.code}) · {c.score}% · {c.why}</small></span>
                  <button type="button" className="btn sm" onClick={() => use(c)}>Pick in the list</button></li>
              ))}
            </ul>
          )}
          <div className="aihelp-row">
            {copy && <button type="button" className="btn sm" onClick={doCopy}>{copied ? 'Copied' : 'Copy text'}</button>}
            <small className="auto">{res.degraded ? 'AI unavailable: built from the system’s own figures.' : 'AI draft: check before you use it.'}</small>
          </div>
        </div>
      )}
    </div>
  )
}
