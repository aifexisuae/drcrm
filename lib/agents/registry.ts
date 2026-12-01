import type { AgentDef } from './types'

const agents = new Map<string, AgentDef>()
export function registerAgent(def: AgentDef) { agents.set(def.key, def) }
export function getAgent(key: string): AgentDef | undefined { return agents.get(key) }
export function listAgents(): AgentDef[] { return [...agents.values()] }
/** Tests only. */
export function clearAgents() { agents.clear() }
