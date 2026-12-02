import { registerAgent, getAgent } from './registry'
import { chemistAgent } from './chemist/agent'
import { followupAgent } from './followup/agent'
import { payoutAgent } from './payout/agent'

/** Registers the agents the product ships. Safe to call more than once. */
export function bootAgents() { for (const a of [chemistAgent, followupAgent, payoutAgent]) if (!getAgent(a.key)) registerAgent(a) }
