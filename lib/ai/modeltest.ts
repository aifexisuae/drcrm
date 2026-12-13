/** One model, one tiny question: did it answer, how fast, and if not, why in plain words. Pure apart from the call it is given, so it can be tested. */
export type ModelTestResult = { ok: true; ms: number; reply: string } | { ok: false; ms: number; why: string }

export async function runModelTest(call: () => Promise<{ text: string }>, now: () => number = Date.now): Promise<ModelTestResult> {
  const t0 = now()
  try {
    const r = await call()
    return { ok: true, ms: now() - t0, reply: (r.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) }
  } catch (e) {
    return { ok: false, ms: now() - t0, why: explainFailure(e) }
  }
}

/** Plain words for the usual causes; the provider's own message is kept (shortened) for anything else. */
export function explainFailure(e: unknown): string {
  const msg = String((e as Error)?.message ?? e ?? 'Unknown error')
  const status = (e as { status?: number })?.status
  if (/no api key/i.test(msg)) return 'No API key is set for this model.'
  if (status === 401 || status === 403 || /api key|unauthori[sz]ed|invalid.*key|permission/i.test(msg)) return 'The key was refused. Check it and save it again.'
  if (status === 429 || /rate limit|quota|credit|billing|exceeded/i.test(msg)) return 'Quota or rate limit reached' + (status ? ` (HTTP ${status})` : '') + '.'
  if (status === 404 || /not found|does not exist|no such model/i.test(msg)) return 'The provider does not know this model name.'
  if (status === 408 || /timeout|timed out|aborted/i.test(msg)) return 'No answer in time.'
  return msg.replace(/\s+/g, ' ').slice(0, 140)
}

export const fmtMs = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`)
