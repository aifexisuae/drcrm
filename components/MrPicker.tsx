'use client'
import { useId, useMemo, useRef, useState } from 'react'
import { searchMrs, type MrOption } from '@/lib/mr-search'

/** Type to find an MR by code, name or HQ / City, then pick it with the mouse or the arrow keys and Enter. Submits the MR id as `name`. */
export function MrPicker({ options, name = 'mr_id' }: { options: MrOption[]; name?: string }) {
  const id = useId()
  const [text, setText] = useState('')
  const [picked, setPicked] = useState<MrOption | null>(null)
  const [open, setOpen] = useState(false)
  const [hl, setHl] = useState(0)
  const ref = useRef<HTMLInputElement>(null)
  const found = useMemo(() => searchMrs(options, text), [options, text])
  const choose = (m: MrOption) => { setPicked(m); setText(`${m.code} · ${m.name}`); setOpen(false) }
  return (
    <div style={{ position: 'relative', minWidth: 280 }}>
      <input type="hidden" name={name} value={picked?.id ?? ''} />
      <input ref={ref} className="fld" style={{ width: '100%' }} role="combobox" aria-expanded={open} aria-controls={`${id}-list`} aria-autocomplete="list" autoComplete="off"
        placeholder={options.length ? 'Type code, name or HQ / City' : 'No MR yet'} value={text} disabled={!options.length}
        required={!picked} onInvalid={e => e.currentTarget.setCustomValidity('Pick an MR from the list.')} onInput={e => e.currentTarget.setCustomValidity('')}
        onChange={e => { setText(e.target.value); setPicked(null); setOpen(true); setHl(0) }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={e => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setHl(h => Math.min(h + 1, found.length - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHl(h => Math.max(h - 1, 0)) }
          else if (e.key === 'Enter' && open && found[hl]) { e.preventDefault(); choose(found[hl]) }
          else if (e.key === 'Escape') setOpen(false)
        }} />
      {picked && <button type="button" className="btn sm" style={{ position: 'absolute', right: 4, top: 4 }} onClick={() => { setPicked(null); setText(''); setOpen(true); ref.current?.focus() }} aria-label="Clear the chosen MR">Clear</button>}
      {open && !picked && (
        <ul id={`${id}-list`} role="listbox" style={{ position: 'absolute', zIndex: 20, left: 0, right: 0, top: '100%', margin: '4px 0 0', padding: 0, listStyle: 'none', background: '#fff', border: '1px solid #cfd6df', borderRadius: 10, boxShadow: '0 6px 18px #0002', maxHeight: 320, overflow: 'auto' }}>
          {found.length === 0 && <li style={{ padding: '10px 12px' }} className="muted">No MR matches “{text}”.</li>}
          {found.map((m, i) => (
            <li key={m.id} role="option" aria-selected={i === hl} onMouseDown={e => { e.preventDefault(); choose(m) }} onMouseEnter={() => setHl(i)}
              style={{ padding: '8px 12px', cursor: 'pointer', background: i === hl ? '#eef1ff' : '#fff', borderBottom: '1px solid #eef0f4' }}>
              <span className="mono" style={{ marginRight: 8 }}>{m.code}</span><b style={{ fontWeight: 600 }}>{m.name}</b>
              {m.hqs.length > 0 && <div className="muted" style={{ fontSize: 12 }}>{m.hqs.join(', ')}</div>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
