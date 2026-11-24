/** Runs fn over items with at most `limit` in flight. Stops starting new work after the first failure and rethrows it. */
export async function mapPool<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0, failed: unknown = null
  const worker = async () => {
    while (failed === null) {
      const i = next++
      if (i >= items.length) return
      try { out[i] = await fn(items[i], i) } catch (e) { failed = e ?? new Error('failed'); return }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length || 1) }, worker))
  if (failed !== null) throw failed
  return out
}

export const chunk = <T,>(a: T[], n: number): T[][] => { const o: T[][] = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o }

/**
 * Reads every row of a paged query. Hosted Supabase returns at most 1000 rows per request, so pages are fetched in waves of
 * several at once (the query must have a stable order). 100,000 rows take about 17 waves instead of 100 one-after-another trips.
 */
export async function pageAllWaves<T>(q: (from: number, to: number) => PromiseLike<{ data: T[] | null; error?: { message: string } | null }>, wave = 6): Promise<T[]> {
  const out: T[] = []
  for (let page = 0; ; page += wave) {
    const res = await Promise.all(Array.from({ length: wave }, (_, k) => q((page + k) * 1000, (page + k) * 1000 + 999)))
    let done = false
    for (const r of res) {
      if (r.error) throw new Error(r.error.message)
      out.push(...(r.data ?? []))
      if (!r.data || r.data.length < 1000) { done = true; break }
    }
    if (done) return out
  }
}
