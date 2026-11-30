import { after } from 'next/server'

/** Runs bookkeeping (logs, audit lines) after the reply has been sent, so the person does not wait for it. Outside a web request it simply runs and waits. */
export async function defer(fn: () => PromiseLike<unknown> | unknown): Promise<void> {
  try { after(async () => { try { await fn() } catch { /* bookkeeping must never break an answer */ } }) }
  catch { try { await fn() } catch { /* same */ } }
}
