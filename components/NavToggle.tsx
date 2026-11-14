'use client'
import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'

/** Menu button and dim overlay for phones and tablets, where the sidebar slides in as a drawer. Hidden by CSS on wide screens. */
export function NavToggle() {
  const [open, setOpen] = useState(false)
  const path = usePathname()
  useEffect(() => { setOpen(false) }, [path])
  useEffect(() => {
    document.body.classList.toggle('nav-open', open)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('keydown', onKey)
    return () => { document.body.classList.remove('nav-open'); document.removeEventListener('keydown', onKey) }
  }, [open])
  return (
    <>
      <button type="button" className="navbtn" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} aria-controls="sidenav" onClick={() => setOpen(o => !o)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d={open ? 'M6 6l12 12M18 6 6 18' : 'M4 7h16M4 12h16M4 17h16'} /></svg>
      </button>
      {open && <div className="scrim" onClick={() => setOpen(false)} aria-hidden="true" />}
    </>
  )
}
