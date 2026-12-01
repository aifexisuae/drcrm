import { registerAgent, getAgent } from './registry'
import { chemistAgent } from './chemist/agent'

/** Registers the agents the product ships. Safe to call more than once. */
export function bootAgents() { if (!getAgent(chemistAgent.key)) registerAgent(chemistAgent) }
