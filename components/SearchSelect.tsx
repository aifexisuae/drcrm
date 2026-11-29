'use client'
import { useEffect, useMemo, useRef, useState } from 'react'

export type Option = { value: string; label: string; hint?: string }

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

/** Edit distance, capped: enough to forgive one typo. */
function within1(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0, j = 0, edits = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue }
    if (++edits > 1) return false
    if (a.length > b.length) i++; else if (a.length < b.length) j++; else { i++; j++ }
  }
  return edits + (a.length - i) + (b.length - j) <= 1
}

/** 0 = no match. Every word typed must match something; word-start beats inside-a-word beats a typo. */
export function fuzzyScore(query: string, text: string): number {
  const q = norm(query).split(' ').filter(Boolean)
  if (!q.length) return 1
  const words = norm(text).split(' ')
  const flat = words.join(' ')
  let total = 0
  for (const t of q) {
    let best = 0
    for (const w of words) {
      if (w === t) best = Math.max(best, 5)
      else if (w.startsWith(t)) best = Math.max(best, 4)
      else if (t.length >= 4 && within1(t, w.slice(0, t.length + 1)) || t.length >= 4 && within1(t, w)) best = Math.max(best, 2)
    }
    if (!best && flat.includes(t)) best = 3
    if (!best) return 0
    total += best
  }
  return total + (flat.startsWith(norm(query)) ? 3 : 0)
}

/** A select you can type into: matches name and code together, forgives small typos, works with the keyboard, and still posts one plain value with the form. */
export function SearchSelect({ name, options, required, placeholder = 'Type a name or code…', defaultValue = '', disabled, onPick }: {
  name: string; options: Option[]; required?: boolean; placeholder?: string; defaultValue?: string; disabled?: boolean; onPick?: (value: string) => void
}) {
  const start = options.find(o => o.value === defaultValue)
  const [value, setValue] = useState(start?.value ?? '')
  const [text, setText] = useState(start?.label ?? '')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)

  const shown = useMemo(() => {
    if (value && text === options.find(o => o.value === value)?.label) return options.slice(0, 50)   // just picked: show the list again on focus
    return options.map(o => ({ o, s: fuzzyScore(text, `${o.label} ${o.hint ?? ''}`) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s || a.o.label.localeCompare(b.o.label)).slice(0, 50).map(x => x.o)
  }, [text, options, value])

  useEffect(() => { setActive(0) }, [text])
  useEffect(() => { input.current?.setCustomValidity(required && !value ? 'Choose one from the list.' : '') }, [value, required])
  useEffect(() => {
    const off = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', off); return () => document.removeEventListener('mousedown', off)
  }, [])

  const pick = (o: Option) => { setValue(o.value); setText(o.label); setOpen(false); onPick?.(o.value) }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive(a => Math.min(a + 1, shown.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(a - 1, 0)) }
    else if (e.key === 'Enter' && open && shown[active]) { e.preventDefault(); pick(shown[active]) }
    else if (e.key === 'Escape') setOpen(false)
  }

  return (
    <div className="ss" ref={box}>
      <input type="hidden" name={name} value={value} />
      <input ref={input} className="fld" role="combobox" aria-expanded={open} aria-autocomplete="list" autoComplete="off" disabled={disabled}
        value={text} placeholder={placeholder} required={required}
        onChange={e => { setText(e.target.value); setValue(''); setOpen(true) }} onFocus={() => setOpen(true)} onKeyDown={onKey} />
      {value && <button type="button" className="ss-x" aria-label="Clear" onClick={() => { setValue(''); setText(''); setOpen(true); input.current?.focus() }}>×</button>}
      {open && (
        <ul className="ss-list" role="listbox">
          {shown.length === 0 && <li className="ss-none">Nothing matches “{text}”.</li>}
          {shown.map((o, i) => (
            <li key={o.value} role="option" aria-selected={o.value === value} className={i === active ? 'on' : ''} onMouseDown={e => { e.preventDefault(); pick(o) }} onMouseEnter={() => setActive(i)}>
              <span>{o.label}</span>{o.hint && <small>{o.hint}</small>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
