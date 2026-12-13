import type { Provider } from './catalog'

/** `pdf`: a PDF (base64) sent with the message so the model sees the pages themselves, not only the text. Only some providers can read it (see `readsPdfPages`). */
export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string; pdf?: { base64: string } }

/** Providers that accept a PDF as input and look at its pages. */
export const readsPdfPages = (p: Provider) => p === 'anthropic' || p === 'google'

/** The request bodies, built apart from the network call so they can be tested. */
export function anthropicBody(model: string, maxTokens: number, messages: ChatMessage[], temperature?: number) {
  const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n') || undefined
  return { model, max_tokens: maxTokens, ...(temperature !== undefined ? { temperature } : {}), system, messages: messages.filter(m => m.role !== 'system').map(m => m.pdf
    ? { role: m.role, content: [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: m.pdf.base64 } }, { type: 'text', text: m.content }] }
    : { role: m.role, content: m.content }) }
}
export function googleBody(maxTokens: number, messages: ChatMessage[], temperature?: number) {
  const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n')
  return {
    systemInstruction: system ? { parts: [{ text: system }] } : undefined,
    contents: messages.filter(m => m.role !== 'system').map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [...(m.pdf ? [{ inlineData: { mimeType: 'application/pdf', data: m.pdf.base64 } }] : []), { text: m.content }] })),
    generationConfig: { maxOutputTokens: maxTokens, ...(temperature !== undefined ? { temperature } : {}) },
  }
}
export type ProviderResult = { text: string; promptTokens: number; completionTokens: number; /** The reply stopped because it hit the output limit, so it is incomplete. */ truncated?: boolean }
/** True when the provider says the reply was cut off by the output limit. */
export function wasTruncated(provider: Provider, j: any): boolean {   // eslint-disable-line @typescript-eslint/no-explicit-any
  if (provider === 'anthropic') return j?.stop_reason === 'max_tokens'
  if (provider === 'google') return j?.candidates?.[0]?.finishReason === 'MAX_TOKENS'
  return j?.choices?.[0]?.finish_reason === 'length'
}
export class ProviderError extends Error {
  constructor(public kind: 'rate_limited' | 'quota' | 'error', message: string, public status?: number) { super(message) }
}

function classify(status: number, body: string): ProviderError {
  const b = body.slice(0, 300)
  if (status === 429) return new ProviderError('rate_limited', `Rate limited: ${b}`, status)
  if (status === 402 || /quota|credit|insufficient|billing|exceeded/i.test(b) && status >= 400 && status < 500 && status !== 400)
    return new ProviderError('quota', `Quota or credits exhausted: ${b}`, status)
  return new ProviderError('error', `HTTP ${status}: ${b}`, status)
}

export const CALL_TIMEOUT_MS = 90_000  // free models can take over a minute on a long statement

async function post(url: string, headers: Record<string, string>, body: unknown, timeoutMs = CALL_TIMEOUT_MS) {
  let res: Response
  try {
    res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) })
  } catch (e) {
    throw new ProviderError('error', `Network error: ${(e as Error).message}`, /timeout|aborted/i.test((e as Error).message) ? 408 : undefined)
  }
  const text = await res.text()
  if (!res.ok) throw classify(res.status, text)
  try { return JSON.parse(text) } catch { throw new ProviderError('error', 'Provider returned invalid JSON') }
}

async function callOnce(
  provider: Provider, model: string, apiKey: string, messages: ChatMessage[], maxTokens: number, timeoutMs = CALL_TIMEOUT_MS, temperature?: number,
): Promise<ProviderResult> {
  if (messages.some(m => m.pdf) && !readsPdfPages(provider)) throw new ProviderError('error', 'This model cannot read PDF pages')
  if (provider === 'openrouter' || provider === 'openai') {
    const url = provider === 'openrouter' ? 'https://openrouter.ai/api/v1/chat/completions' : 'https://api.openai.com/v1/chat/completions'
    const j = await post(url, { Authorization: `Bearer ${apiKey}` }, { model, messages, max_tokens: maxTokens, ...(temperature !== undefined && provider === 'openrouter' ? { temperature } : {}) }, timeoutMs)
    const text = j?.choices?.[0]?.message?.content
    if (typeof text !== 'string') throw new ProviderError('error', `No content in response${j?.error ? ': ' + JSON.stringify(j.error).slice(0, 200) : ''}`)
    return { text, promptTokens: j.usage?.prompt_tokens ?? 0, completionTokens: j.usage?.completion_tokens ?? 0, truncated: wasTruncated(provider, j) }
  }
  if (provider === 'anthropic') {
    const j = await post('https://api.anthropic.com/v1/messages', { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, anthropicBody(model, maxTokens, messages, temperature), timeoutMs)
    const text = j?.content?.filter((b: { type: string }) => b.type === 'text').map((b: { text: string }) => b.text).join('')
    if (typeof text !== 'string') throw new ProviderError('error', 'No content in response')
    return { text, promptTokens: j.usage?.input_tokens ?? 0, completionTokens: j.usage?.output_tokens ?? 0, truncated: wasTruncated('anthropic', j) }
  }
  // google
  const j = await post(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': apiKey }, googleBody(maxTokens, messages, temperature), timeoutMs)
  const text = j?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? '').join('')
  if (typeof text !== 'string') throw new ProviderError('error', 'No content in response')
  return { text, promptTokens: j.usageMetadata?.promptTokenCount ?? 0, completionTokens: j.usageMetadata?.candidatesTokenCount ?? 0, truncated: wasTruncated('google', j) }
}

/** A model that refuses the temperature setting (HTTP 400 naming it) is asked again without it, so a fixed temperature can never stop a read. */
export async function callProvider(
  provider: Provider, model: string, apiKey: string, messages: ChatMessage[], maxTokens: number, timeoutMs = CALL_TIMEOUT_MS, temperature?: number,
): Promise<ProviderResult> {
  try { return await callOnce(provider, model, apiKey, messages, maxTokens, timeoutMs, temperature) }
  catch (e) {
    if (temperature !== undefined && e instanceof ProviderError && e.status === 400 && /temperature/i.test(e.message)) return callOnce(provider, model, apiKey, messages, maxTokens, timeoutMs, undefined)
    throw e
  }
}
