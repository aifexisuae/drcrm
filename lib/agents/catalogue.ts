/** The agents the product plans, for the settings screen. An agent only runs when its code is registered; until then it is listed as coming. */
export const AGENT_CATALOGUE: { key: string; title: string; goal: string; available: boolean }[] = [
  { key: 'chemist_exception', title: 'Chemist Exception', goal: 'Resolve an unmatched or ambiguous chemist sale to the right outlet, or get the one piece of information needed to decide.', available: false },
  { key: 'statement_followup', title: 'Statement Follow-up', goal: 'Get the expected distributor statement for the right period into a reviewable or imported state.', available: false },
  { key: 'payout_review', title: 'Payout Review', goal: 'Assemble a traceable review pack from eligible sales and prepare a draft settlement for the existing approval process.', available: false },
]
