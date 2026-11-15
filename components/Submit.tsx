'use client'
import { useFormStatus } from 'react-dom'
import type { ButtonHTMLAttributes } from 'react'

/** A submit button that shows it is working: disabled with a spinner from the click until the server answers, so a double click cannot send twice. */
export function Submit({ children, className = 'btn', ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'>) {
  const { pending } = useFormStatus()
  return (
    <button {...rest} type="submit" className={`${className}${pending ? ' busy' : ''}`} disabled={pending || rest.disabled} aria-busy={pending}>
      {pending && <span className="spin" aria-hidden="true" />}
      <span>{children}</span>
    </button>
  )
}
