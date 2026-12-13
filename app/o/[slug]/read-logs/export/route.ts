import { loadOrg, requirePerm } from '@/lib/auth'
import { csvResponse } from '@/lib/csv'
import { pageAllWaves } from '@/lib/parallel'
import { logToRows, type LogRow } from '@/lib/statements/readstory'

// Downloads the statement read log as a CSV: all of it, one file's story (?key=<fingerprint>), or a name search (?q=).
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const ctx = await loadOrg(slug, `/o/${slug}/read-logs`)
  requirePerm(ctx, 'audit.view')
  const u = new URL(req.url)
  const key = u.searchParams.get('key') ?? '', q = (u.searchParams.get('q') ?? '').trim()
  const rows = await pageAllWaves<LogRow>((a, b) => {
    let s = ctx.sb.from('statement_read_log').select('*').eq('org_id', ctx.org.id)
    if (key) s = s.or(`sha256.eq.${key.replace(/[^0-9a-zA-Z-]/g, '')},file_id.eq.${/^[0-9a-f-]{36}$/i.test(key) ? key : '00000000-0000-0000-0000-000000000000'}`)
    if (q) s = s.ilike('filename', `%${q.replace(/[%_,()]/g, ' ')}%`)
    return s.order('id').range(a, b)
  })
  return csvResponse(`statement-read-log-${new Date().toISOString().slice(0, 10)}.csv`, logToRows(rows))
}
