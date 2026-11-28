import Link from 'next/link'
import { CATEGORIES, type Totals } from '@/lib/sales'
import { money } from '@/lib/format'

/** The three sales categories as tiles: lines, chemists and value. With `href`, each tile opens the ledger on that category. */
export function SalesTiles({ totals, currency, href }: { totals: Totals; currency: string; href?: (cat: string) => string }) {
  return (
    <div className="cats">
      {CATEGORIES.map(c => {
        const t = totals[c.key]
        const body = (
          <>
            <span className="tag"><i aria-hidden="true">{c.letter}</i>{c.label}</span>
            <b className="v">{money(t.value, currency)}</b>
            <small>{t.lines.toLocaleString()} line{t.lines === 1 ? '' : 's'} · {t.chemists.toLocaleString()} chemist{t.chemists === 1 ? '' : 's'}</small>
            <small>{c.note}</small>
          </>
        )
        return href
          ? <Link key={c.key} className={`cat ${c.cls}`} href={href(c.key)} style={{ textDecoration: 'none', color: 'inherit' }}>{body}</Link>
          : <div key={c.key} className={`cat ${c.cls}`}>{body}</div>
      })}
    </div>
  )
}
