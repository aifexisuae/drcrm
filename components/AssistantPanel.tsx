'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { createPortal } from 'react-dom'

type Card = { title: string; detail: string; href: string; action: string; tone?: string }
type Msg = { role: 'user' | 'assistant'; content: string; cards?: Card[]; degraded?: boolean; secs?: string }

const SUGGEST = [
  "What's waiting for me?",
  'Which advances are still outstanding?',
  'Are there open matching exceptions?',
  'How do I record a payment?',
  'Explain maker-checker in simple words',
]

/** Chat window for the signed-in person. Read-only: it answers from their own data and links to the page where a person acts. */
export function AssistantPanel({ slug, demo = false }: { slug: string; demo?: boolean }) {
  const key = `nemus-ai:${slug}`
  const [open, setOpen] = useState(false)
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [mounted, setMounted] = useState(false)
  const end = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)

  useEffect(() => { setMounted(true) }, [])
  useEffect(() => { try { const v = sessionStorage.getItem(key); if (v) setMsgs(JSON.parse(v)) } catch { /* storage unavailable */ } }, [key])
  useEffect(() => { try { sessionStorage.setItem(key, JSON.stringify(msgs.slice(-30))) } catch { /* storage unavailable */ } }, [msgs, key])
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [msgs, busy, open])
  useEffect(() => {
    if (!open) return
    input.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  const send = useCallback(async (q: string) => {
    q = q.trim()
    if (!q || busy) return
    const history = msgs.slice(-6).map(m => ({ role: m.role, content: m.content }))
    setMsgs(m => [...m, { role: 'user', content: q }]); setText(''); setBusy(true)
    try {
      const res = await fetch('/api/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slug, mode: 'chat', question: q, history }) })
      if (!(res.headers.get('content-type') ?? '').includes('json')) throw new Error('Your session may have expired. Reload the page and sign in again.')
      const j = await res.json()
      if (!j.ok) throw new Error(j.error ?? 'Something went wrong.')
      setMsgs(m => [...m, { role: 'assistant', content: j.text, cards: j.cards, degraded: j.degraded, secs: j.ms ? `${(j.ms.total / 1000).toFixed(1)} s` : undefined }])
    } catch (e) {
      setMsgs(m => [...m, { role: 'assistant', content: (e as Error).message, degraded: true }])
    } finally { setBusy(false) }
  }, [busy, msgs, slug])

  return (
    <>
      <button type="button" className="btn aibtn" onClick={() => setOpen(o => !o)} aria-expanded={open} aria-controls="aipanel">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z" /></svg>
        <span>Ask AI</span>
      </button>
      {mounted && createPortal(<>
      {open && <div className="aiscrim" onClick={() => setOpen(false)} aria-hidden="true" />}
      <aside id="aipanel" className={'aip' + (open ? ' on' : '')} role="dialog" aria-label="AI assistant" aria-hidden={!open}>
        <div className="aip-h">
          <div><b>Assistant</b><small>Answers from your own data. It never changes anything.</small></div>
          <div className="aip-hb">
            {msgs.length > 0 && <button type="button" className="btn sm" onClick={() => setMsgs([])}>Clear</button>}
            <button type="button" className="btn sm" onClick={() => setOpen(false)} aria-label="Close assistant">Close</button>
          </div>
        </div>
        <div className="aip-b" aria-live="polite">
          {!msgs.length && (
            <div className="aip-hello">
              <p>Hello. Ask me about your settlements, advances and exceptions, what is waiting for you, or how a step works.</p>
              <div className="aip-chips">{SUGGEST.map(s => <button key={s} type="button" className="chipbtn" onClick={() => send(s)}>{s}</button>)}</div>
              {demo && <p><a className="btn sm" href={`/o/${slug}/demo/play`} target="_blank" rel="noopener">Watch the guided demo</a></p>}
            </div>
          )}
          {msgs.map((m, i) => (
            <div key={i} className={'aim ' + (m.role === 'user' ? 'u' : 'a') + (m.degraded ? ' warn' : '')}>
              <div className="aim-t">{m.content}</div>
              {m.secs && <small style={{ color: 'var(--muted)', fontSize: 11 }}>answered in {m.secs}</small>}
              {m.cards?.map((c, j) => (
                <Link key={j} href={c.href} className={'aicard ' + (c.tone ?? '')} onClick={() => setOpen(false)}>
                  <span><b>{c.title}</b><small>{c.detail}</small></span><em>{c.action} →</em>
                </Link>
              ))}
            </div>
          ))}
          {busy && <div className="aim a"><div className="aim-t dots" aria-label="Thinking"><i /><i /><i /></div></div>}
          <div ref={end} />
        </div>
        <form className="aip-f" onSubmit={e => { e.preventDefault(); send(text) }}>
          <textarea ref={input} rows={1} value={text} maxLength={600} placeholder="Ask a question…" aria-label="Your question"
            onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(text) } }} />
          <button className="btn pri" type="submit" disabled={busy || !text.trim()}>Send</button>
        </form>
        <p className="aip-n">AI can make mistakes. Figures come from the system, but check anything important on the record itself.</p>
      </aside>
      </>, document.body)}
    </>
  )
}
