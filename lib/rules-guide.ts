// Admin help for the Business rules page. Every rupee figure below is produced by the real
// settlement calculator, so the examples can never drift from what a settlement actually does.
import { calculate, type Base, type LineIn } from '@/lib/settlements/calc'

const L = (id: string, doc_type: LineIn['doc_type'], value: number, collected: number | null = null): LineIn =>
  ({ id, pharmacy_id: 'c1', doc_type, value, collected_value: collected })

/** One month for one chemist: ₹1,00,000 invoiced, ₹10,000 returned, ₹60,000 collected so far. */
export const SAMPLE_LINES: LineIn[] = [
  L('i1', 'invoice', 100000, 60000),
  L('r1', 'return', -10000),
]
export const SAMPLE_PCT = 5

export function sample(base: Base, credit_notes_deducted: boolean) {
  const r = calculate({ lines: SAMPLE_LINES, rule: { business_base: base, credit_notes_deducted }, percentage: SAMPLE_PCT, advances: [], otherDeductions: 0 })
  return { eligible: r.eligible_business, entitlement: r.entitlement, warnings: r.warnings }
}

export function allSamples() {
  return {
    net: sample('net', true),
    netNoDeduct: sample('net', false),
    gross: sample('gross', true),
    collections: sample('collections', true),
    overReturn: calculate({
      lines: [L('i1', 'invoice', 20000, 20000), L('r1', 'return', -30000)],
      rule: { business_base: 'net', credit_notes_deducted: true }, percentage: SAMPLE_PCT, advances: [], otherDeductions: 0,
    }),
  }
}

export const inr = (n: number) => '₹' + n.toLocaleString('en-IN')

export type SettingHelp = {
  key: string
  title: string
  what: string
  choices: { label: string; when: string }[]
  example: string[]
  caution?: string
}

export function settingHelp(): SettingHelp[] {
  const s = allSamples()
  const line = (name: string, x: { eligible: number; entitlement: number }) =>
    `${name}: eligible ${inr(x.eligible)}, entitlement at ${SAMPLE_PCT}% = ${inr(x.entitlement)}`
  return [
    {
      key: 'business_base',
      title: 'Business base',
      what: 'Decides which part of a distributor’s sales counts as the business the doctor is paid on.',
      choices: [
        { label: 'Net', when: 'Most common. Pay only on sales that stayed sold: invoices less returns and credit notes.' },
        { label: 'Gross', when: 'Pay on everything invoiced, even if goods came back later. Generous; use only if the doctor agreement says so.' },
        { label: 'Collections', when: 'Pay only on money actually collected from the chemist. Safest for cash flow; slowest for the doctor.' },
      ],
      example: [
        `Sample month: ${inr(100000)} invoiced, ${inr(10000)} returned, ${inr(60000)} collected.`,
        line('Net', s.net), line('Gross', s.gross), line('Collections', s.collections),
      ],
      caution: 'A change applies to settlements created after it is approved. Settlements already made keep the version they used.',
    },
    {
      key: 'credit_notes_deducted',
      title: 'Deduct credit notes, returns and cancellations',
      what: 'Only matters when the base is Net. Switches the deduction of returns on or off.',
      choices: [
        { label: 'Ticked', when: 'Returns and credit notes reduce eligible business (normal Net behaviour).' },
        { label: 'Unticked', when: 'Net behaves like Gross: returns are shown but not deducted.' },
      ],
      example: [
        line('Ticked', s.net), line('Unticked', s.netNoDeduct),
        `If returns are bigger than sales, eligible business is taken as ${inr(0)} and the settlement shows a warning (example: ${inr(20000)} sold, ${inr(30000)} returned).`,
      ],
      caution: 'Has no effect when the base is Gross or Collections.',
    },
    {
      key: 'taxes_included',
      title: 'Statement values include tax',
      what: 'A note of whether the distributor’s statement amounts already contain GST.',
      choices: [
        { label: 'Ticked', when: 'Your distributors’ statements show tax-inclusive values.' },
        { label: 'Unticked', when: 'Statement values are before tax.' },
      ],
      example: ['Recorded with the rule version for audit. Example: an invoice of ₹1,18,000 that includes 18% GST is ₹1,00,000 before tax.'],
      caution: 'Reference only. It does not change any calculation today, so tick it to match reality, not to move the numbers.',
    },
    {
      key: 'match_threshold',
      title: 'Chemist matching threshold (%)',
      what: 'How closely a chemist name on a distributor statement must resemble a name in your master list to be matched automatically.',
      choices: [
        { label: '95–100', when: 'Very strict. Few wrong matches, but many lines go to Exceptions for a person to resolve.' },
        { label: '85 (default)', when: 'Balanced. Fixes small spelling or spacing differences.' },
        { label: '70–80', when: 'Loose. Fewer exceptions, but a higher risk of linking sales to the wrong chemist.' },
      ],
      example: [
        '“Sri Balaji Medicals” vs “Shri Balaji Medical” scores about 90, so it matches at 85 but goes to Exceptions at 95.',
        'Lines below the threshold are never guessed; they wait in Exceptions for a person.',
      ],
      caution: 'It affects only name matching, never the money maths. If unsure, keep 85 and watch the Exceptions queue for a month.',
    },
  ]
}
