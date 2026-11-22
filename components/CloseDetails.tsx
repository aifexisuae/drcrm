'use client'

/** Closes the <details> panel it sits in (used by pop-up panels that cover their own opening button). */
export function CloseDetails({ children = 'Close' }: { children?: React.ReactNode }) {
  return <button type="button" className="btn sm" onClick={e => e.currentTarget.closest('details')?.removeAttribute('open')}>{children}</button>
}
