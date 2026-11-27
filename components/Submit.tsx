'use client'
import { useFormStatus } from 'react-dom'
import { useEffect, useState, type ButtonHTMLAttributes } from 'react'

/** A submit button that shows it is working: disabled with a spinner from the click until the server answers, so a double click cannot send twice. */
export function Submit({ children, className = 'btn', ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'>) {
  const { pending } = useFormStatus()
  // Every button of one form shares the form's pending state; only the one that was pressed shows the spinner, the others are just locked.
  const [mine, setMine] = useState(false)
  useEffect(() => { if (!pending) setMine(false) }, [pending])
  const busy = pending && mine
  return (
    <button {...rest} type="submit" onClick={e => { setMine(true); rest.onClick?.(e) }} className={`${className}${busy ? ' busy' : ''}`} disabled={pending || rest.disabled} aria-busy={busy}>
      {busy && <span className="spin" aria-hidden="true" />}
      <span>{children}</span>
    </button>
  )
}
