// When no rule matches a file and the source allows it, the AI may propose which distributor and statement type it is.
// It never supplies a period (that is read from the file name or the file's own text) and its answer is checked against the organisation's distributors.
import { normalizeName } from '../forms'

export type DistributorRef = { id: string; name: string }
export type Proposal = { distributor_id: string; distributor_name: string; kind: 'invoice' | 'stock_sale' }

export const CLASSIFY_SYSTEM = `You help route files received from pharmaceutical distributors. You are given a file name, an email subject and sender, the start of the file's text, and the list of distributors the organisation works with.
Return ONLY a JSON object, no commentary: {"distributor": string|null, "kind": "invoice"|"stock_sale"|null}
"distributor" must be copied exactly from the list, or null if you are not sure. "stock_sale" means a stock-and-sale / customer-wise product sales report; "invoice" means invoices and credit notes. Never guess.`

export function classifyPrompt(o: { filename: string; subject?: string | null; sender?: string | null; text?: string | null; distributors: DistributorRef[] }): string {
  return [
    `File name: ${o.filename}`, o.subject ? `Email subject: ${o.subject}` : '', o.sender ? `Sender: ${o.sender}` : '',
    `Distributors: ${o.distributors.map(d => d.name).join(' | ')}`,
    o.text ? `Start of the file:\n${o.text.slice(0, 1500)}` : '',
  ].filter(Boolean).join('\n')
}

/** Parses the model's reply for the distributor alone (the statement type is already chosen). Kept only if it is exactly one of the organisation's. */
export function parseDistributor(reply: string, distributors: DistributorRef[]): DistributorRef | null {
  const m = /\{[\s\S]*\}/.exec(reply)
  if (!m) return null
  let j: { distributor?: unknown }
  try { j = JSON.parse(m[0]) } catch { return null }
  if (typeof j.distributor !== 'string') return null
  const want = normalizeName(j.distributor)
  const hit = distributors.filter(d => normalizeName(d.name) === want)
  return hit.length === 1 ? hit[0] : null
}

/** Parses the model's reply and keeps it only if the distributor is exactly one of the organisation's. */
export function parseProposal(reply: string, distributors: DistributorRef[]): Proposal | null {
  const m = /\{[\s\S]*\}/.exec(reply)
  if (!m) return null
  let j: { distributor?: unknown; kind?: unknown }
  try { j = JSON.parse(m[0]) } catch { return null }
  if (typeof j.distributor !== 'string' || (j.kind !== 'invoice' && j.kind !== 'stock_sale')) return null
  const want = normalizeName(j.distributor)
  const hit = distributors.filter(d => normalizeName(d.name) === want)
  return hit.length === 1 ? { distributor_id: hit[0].id, distributor_name: hit[0].name, kind: j.kind } : null
}
