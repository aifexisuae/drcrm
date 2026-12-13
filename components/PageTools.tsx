'use client'
import { useRouter, usePathname } from 'next/navigation'

/** "Back" returns to the screen the person came from (inside this app); "Export PDF" opens the browser's print box, where "Save as PDF" is the destination. */
export function BackButton({ slug }: { slug: string }) {
  const router = useRouter()
  const path = usePathname()
  if (path === `/o/${slug}`) return null
  const back = () => {
    const ref = document.referrer
    if (ref && ref.startsWith(window.location.origin) && window.history.length > 1) router.back()
    else router.push(`/o/${slug}`)
  }
  return <button type="button" className="btn backbtn" onClick={back} aria-label="Back to the previous screen">← Back</button>
}

export function ExportPdfButton() {
  return <button type="button" className="btn" onClick={() => window.print()} title="Opens the print box. Choose Save as PDF.">Export PDF</button>
}
