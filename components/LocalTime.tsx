'use client'
import { useEffect, useState } from 'react'

const OPTS: Intl.DateTimeFormatOptions = { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }
/** "13 Nov 2026, 17:45", the same style as the rest of the app. Without a zone it uses the viewer's own (browser) time zone. */
export const fmtDateTime = (ts: string, timeZone?: string) => new Date(ts).toLocaleString('en-GB', { ...OPTS, timeZone })

/** Shows a timestamp in the viewer's own time zone. The server cannot know it, so it first renders UTC and the browser then corrects it. */
export function LocalTime({ ts }: { ts: string }) {
  const [text, setText] = useState(() => fmtDateTime(ts, 'UTC') + ' UTC')
  useEffect(() => setText(fmtDateTime(ts)), [ts])
  return <time dateTime={ts}>{text}</time>
}
