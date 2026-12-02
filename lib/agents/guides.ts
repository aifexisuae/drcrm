/** Plain-language administrator guides, one per agent. Shown as a tab on the AI agents page. Keep in step with the agent code. */
export type Guide = {
  key: string
  purpose: string
  triggers: { when: string; who: string }[]
  logic: string[]
  example: { situation: string; steps: string[]; result: string }
  prerequisites: string[]
  settings: { name: string; effect: string; advice: string }[]
  preview: string
  live: string
  never: string[]
  reviewing: string[]
  trouble: { problem: string; fix: string }[]
}

const BUDGETS = [
  { name: 'Steps per run', effect: 'How many tools the agent may use in one run before it must stop.', advice: 'Leave at 6. Raise only if cases are escalating for running out of steps.' },
  { name: 'Model tokens per run', effect: 'Approximate size of text sent to and from the AI model in one run.', advice: 'Leave at 20,000. This is the main cost control.' },
  { name: 'Seconds per run', effect: 'Hard time limit for one run.', advice: 'Leave at 120.' },
  { name: 'Owner for stuck cases', effect: 'The person told when the agent cannot finish a case (needs a decision, ran out of budget, or its answer did not match the records).', advice: 'Name one person. If blank, everyone who can manage agents is told.' },
]

export const GUIDES: Record<string, Guide> = {
  chemist_exception: {
    key: 'chemist_exception',
    purpose: 'A distributor statement line names a chemist the system could not match to one outlet in the chemist master. The agent investigates the line, tells the reviewer which outlet it is most likely to be and why, or asks for the one missing detail. It never guesses silently.',
    triggers: [
      { when: 'A person clicks “Investigate” on an open exception in Exceptions.', who: 'Anyone with the Resolve exceptions permission.' },
      { when: 'There is no automatic trigger yet. Nothing runs by itself for this agent.', who: 'n/a' },
    ],
    logic: [
      'Reads the statement line and the source row it came from (name, address text, anything printed near it).',
      'Takes the PIN code from that text. A distributor’s own customer code (the number after the name) is removed first so it is not mistaken for a PIN.',
      'Looks for an approved mapping for the same distributor + printed name + PIN. If one exists it is reused (in Live mode it is applied; in Preview it is only proposed).',
      'Otherwise searches the chemist master by name, address and PIN. A different PIN rules an outlet out; a missing PIN does not.',
      'Outlets a reviewer rejected before for this printed name are never offered again.',
      'If exactly one outlet stands out, it proposes that mapping with the evidence. If not, it asks one question naming the missing detail (for example the PIN or locality) and waits for the reply.',
      'A proposal changes nothing in the ledger. A reviewer approves it in the normal Assign flow; saving the alias there also stores the approved mapping so the next statement is recognised.',
    ],
    example: {
      situation: 'RSM Pharma’s October statement has “SRI RAM MEDICALS 104522” with address text “Jayanagar, Bengaluru 560011”. The master has two outlets called Sri Ram Medicals: Jayanagar (560011) and Banashankari (560041).',
      steps: ['The agent reads the row and finds PIN 560011 (104522 is the distributor’s code, so it is ignored).', 'It searches the master: both outlets match the name, only Jayanagar matches the PIN.', 'It proposes the Jayanagar outlet with the row text as evidence. The exception stays open.'],
      result: 'The reviewer opens the exception, sees the blue “AI agent” note, assigns the Jayanagar outlet with “save alias” on, and next month’s statement with the same name and PIN is matched automatically. If the row had no PIN, the agent would instead ask: “Which PIN or locality does the source row carry?”',
    },
    prerequisites: [
      'Chemist master filled in with registered name and address (the PIN is read from the address text; the master has no separate PIN column).',
      'Statements imported with their source rows kept.',
      'The person who clicks Investigate needs “Resolve exceptions”.',
    ],
    settings: [
      { name: 'Switched on', effect: 'Without it Investigate says the agent is off.', advice: 'Switch on in Preview first.' },
      { name: 'Mode', effect: 'Preview: proposes only. Live: may also apply an already-approved mapping to the line.', advice: 'Stay in Preview until reviewers agree with its proposals for a few weeks.' },
      ...BUDGETS,
      { name: 'Follow-ups per case', effect: 'Not used by this agent.', advice: 'Ignore.' },
    ],
    preview: 'Looks, proposes and asks. Nothing on the statement line or exception changes.',
    live: 'Applies only an existing approved mapping for the same distributor, name and PIN. New matches are still only proposed.',
    never: ['Match a line from a new inference without a reviewer.', 'Use tax ID or distributor code as a match on its own (they are evidence only).', 'Offer an outlet a reviewer rejected for this name.', 'Touch another organisation’s data.'],
    reviewing: ['Exceptions screen: the blue “AI agent” line shows what it found.', 'Admin → AI agents → Cases: each step, with its evidence.', 'Audit log records every mapping created or approved.'],
    trouble: [
      { problem: 'Investigate says the agent is off.', fix: 'Switch it on in Settings (Overview tab).' },
      { problem: 'It always asks for the PIN.', fix: 'The source row has no PIN. Check the PDF reading keeps the address column, or add the PIN in the reply box on the case.' },
      { problem: 'Case says “the records disagree”.', fix: 'The agent said resolved but the line is still unmatched. Open the case, resolve the line by hand.' },
    ],
  },

  statement_followup: {
    key: 'statement_followup',
    purpose: 'A distributor statement is overdue, failed to import, or is for the wrong period. The agent finds out why and prepares ONE follow-up message for a person to approve. It never sends anything.',
    triggers: [
      { when: 'Automatically, on the scheduled agent run, for any expected statement that is overdue or failed (at most 10 new cases per run).', who: 'System, only for organisations where this agent is switched on.' },
      { when: 'A person clicks “Ask AI agent” on a statement in Statement tracker.', who: 'Anyone with the Manage distributors permission.' },
    ],
    logic: [
      'Reads the expected statement: distributor, period, due date, state (not yet due, awaiting, overdue, failed, received, exempt).',
      'Searches recently received files and the intake mailbox for a candidate (odd subject lines and file names included).',
      'Checks the distributor and period of any candidate before linking it. A file for a different month is a wrong-period file.',
      'For failed imports, reads the failure reason, using only files that cover the expected period.',
      'Checks recent reminders and drafts. If anything was sent or drafted in the last 3 days, or an open draft of that kind exists, it does not draft another.',
      'Drafts one message of the right kind: missing, wrong period, failed import, or corrected copy. Drafts never contain links.',
      'Outside text (file names, subjects, senders) is cleaned and treated as data, never as instructions.',
    ],
    example: {
      situation: 'Avenues’ October statement was due on the 7th with 2 grace days. On the 12th it is overdue. The intake mailbox holds “Avenues Sept sales.pdf”, received on the 11th.',
      steps: ['The agent reads the expected statement: October, overdue by 5 days.', 'It finds the September file, checks the period, and sees it is not October.', 'It checks recent contact: nothing in the last 3 days.', 'It writes a “wrong period” draft asking Avenues to send the October copy.'],
      result: 'The draft appears under AI agents → Follow-up drafts. The statement owner approves it, copies the text and sends it by email. If they approve it twice or the cron fires again, no second draft is made.',
    },
    prerequisites: [
      'A reporting calendar per distributor in Statement tracker (frequency, due days, grace days, first period).',
      'A statement owner per distributor (the person who follows up).',
      'Intake mailbox connected, if you want it to find misnamed attachments.',
      'The scheduled agent run is active (the cron on your hosting).',
    ],
    settings: [
      { name: 'Switched on', effect: 'Without it no cases are opened automatically and the button says the agent is off.', advice: 'Switch on in Preview.' },
      { name: 'Mode', effect: 'Drafts are prepared in both modes. Nothing is ever sent by the system in either.', advice: 'Preview is fine; Live adds nothing for drafts today.' },
      ...BUDGETS,
      { name: 'Follow-ups per case', effect: 'The most drafts one case may prepare.', advice: 'Leave at 3 so a distributor is never chased repeatedly.' },
    ],
    preview: 'Prepares drafts for approval.',
    live: 'Same as Preview today. Automatic sending is a later stage and needs verified contacts and approved templates.',
    never: ['Send an email or message.', 'Put links in a draft.', 'Link a file for the wrong distributor or period.', 'Draft a second message inside 3 days of the last contact.'],
    reviewing: ['AI agents → Follow-up drafts: approve or reject. Approving only marks it approved.', 'Statement tracker shows the state of each statement.', 'Cases shows what it checked.'],
    trouble: [
      { problem: 'No cases appear for overdue statements.', fix: 'Agent is off, or no calendar is set for that distributor, or the scheduled run is not active.' },
      { problem: 'No draft for an overdue statement.', fix: 'A draft or reminder already exists in the last 3 days, or the statement has no owner/contact context. Open the case.' },
      { problem: 'Drafts mention the wrong person.', fix: 'Set the statement owner on the distributor’s reporting calendar.' },
    ],
  },

  payout_review: {
    key: 'payout_review',
    purpose: 'Prepares a review pack for one doctor and one month so a reviewer can see the figures, what blocks payment, and what changed against the last settlement. All numbers come from the existing settlement calculator. The agent only explains.',
    triggers: [
      { when: 'A person picks a doctor and month under “AI review pack” on the Settlements page and clicks “Ask AI agent to review”.', who: 'Anyone with the Calculate settlements permission who can see that doctor.' },
      { when: 'There is no automatic trigger yet.', who: 'n/a' },
    ],
    logic: [
      'Checks the person may review this doctor: they need Calculate settlements and either see-all-territories or be that doctor’s MR or ASM.',
      'Runs the existing calculator in preview: nothing is saved. If the period cannot be calculated (no rule, commitment or matched lines) the reason is recorded.',
      'Lists blockers: unresolved statement lines in the period, pharmacy mappings awaiting approval, and any settlement that already exists.',
      'Compares eligible business with the previous settlement and flags a swing of 50% or more.',
      'Saves one pack for the doctor and period (a re-run refreshes it) with a short plain-language note from the AI, no links.',
      'A fingerprint of the inputs is stored. If lines, rule, commitment or exceptions change later, the agent can tell the pack is stale and will not call the case resolved.',
    ],
    example: {
      situation: 'Dr Mehta, October. Two matched lines total 1,500 INR; commitment 10%. One October line is still in the exception queue.',
      steps: ['Calculator preview: eligible business 1,500, entitlement 150, payable 150.', 'Blockers: 1 unresolved statement line not counted.', 'Previous settlement had 900 eligible business: up 66.7%, flagged.', 'Saves the pack with a note: clear the exception, check the large increase, then calculate the draft.'],
      result: 'The pack shows on the Settlements page. Once the exception is resolved, asking again produces a new fingerprint and a refreshed pack. The reviewer then uses the normal “Calculate a settlement” form; approval and payment are unchanged.',
    },
    prerequisites: [
      'Legal review of doctor payouts completed (keep the agent off on live data until then).',
      'An active business rule, an approved commitment per doctor, and approved pharmacy mappings (the same as for calculating a settlement).',
      'Doctors assigned to an MR or ASM if reviewers do not have see-all-territories.',
    ],
    settings: [
      { name: 'Switched on', effect: 'Without it the Settlements page button says the agent is off.', advice: 'Keep off on live data until the legal review is done. Use Preview.' },
      { name: 'Mode', effect: 'Packs are saved in both modes. The agent never changes a settlement in either.', advice: 'Preview.' },
      ...BUDGETS,
      { name: 'Follow-ups per case', effect: 'Not used by this agent.', advice: 'Ignore.' },
    ],
    preview: 'Saves the review pack only.',
    live: 'Same as Preview. Live adds no settlement actions for this agent.',
    never: ['Create, change, approve, authorise or pay a settlement.', 'Write its own figures: every number comes from the calculator.', 'Show a doctor the reviewer may not see.', 'Describe a doctor as ready to be paid.'],
    reviewing: ['Settlements → AI review pack: figures, blockers, note, date prepared.', 'Re-run before relying on an old pack: it is a snapshot.', 'Cases shows each step; the audit log records the pack save.'],
    trouble: [
      { problem: 'Button says the agent is off.', fix: 'Switch it on under Overview → Payout Review.' },
      { problem: 'Pack says “cannot be calculated”.', fix: 'No approved mapping, rule or commitment, or no matched lines. The reason is in the pack.' },
      { problem: 'You cannot pick a doctor / review is refused.', fix: 'You lack Calculate settlements, or the doctor is not yours and you lack see-all-territories.' },
    ],
  },
}
