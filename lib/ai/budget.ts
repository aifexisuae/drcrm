// Budget and privacy helpers for the AI router. Pure functions (no framework or database imports), so they can be tested on their own.

/** Purposes whose messages carry the organisation's documents (statements, files, emails). The "allow document transfer" switch stops all of these. */
export const DOCUMENT_PURPOSES = ['statement_pdf', 'statement_layout', 'statement_pages', 'agent_classify'] as const
export const isDocumentPurpose = (purpose: string) => (DOCUMENT_PURPOSES as readonly string[]).includes(purpose)

/** Worst-case cost in USD of one paid call: the prompt as sent, plus a full-length reply. Characters per token is taken as 3, which over-estimates on purpose. */
export function projectCostUsd(messages: { content: string }[], c: { input_cost_per_mtok?: number | string | null; output_cost_per_mtok?: number | string | null; max_output_tokens?: number | null }, maxTokens?: number, extraPromptTokens = 0): number {
  const promptTokens = Math.ceil(messages.reduce((t, m) => t + m.content.length, 0) / 3) + extraPromptTokens
  const completionTokens = Math.min(c.max_output_tokens ?? 1024, maxTokens ?? 1e9)
  const usd = (promptTokens * Number(c.input_cost_per_mtok ?? 0) + completionTokens * Number(c.output_cost_per_mtok ?? 0)) / 1e6
  return Math.round(usd * 1e6) / 1e6
}
