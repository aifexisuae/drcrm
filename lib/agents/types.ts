// The shared pieces of the autonomous agents. Pure types and helpers (no framework or database imports) so the runner can be tested with fixtures.
import type { z } from 'zod'

export type CaseStatus = 'open' | 'running' | 'awaiting_evidence' | 'awaiting_approval' | 'escalated' | 'resolved'
export type EvidenceRef = { type: string; id: string; label?: string }

export type AgentSettings = {
  org_id: string; agent: string; enabled: boolean; mode: 'preview' | 'live'
  max_steps: number; max_tokens: number; max_seconds: number; max_followups: number; owner_user_id: string | null
}
export type CaseRow = {
  id: string; org_id: string; agent: string; subject_type: string; subject_id: string; goal: string
  status: CaseStatus; outcome: string | null; next_action: string | null; awaiting_event: string | null; next_event_at: string | null
  state: Record<string, unknown>; evidence: Record<string, unknown>[]; owner_user_id: string | null; opened_by: string | null
  followups: number; steps_total: number; tokens_total: number; version: number
}
export type StepRow = { seq: number; kind: 'tool' | 'finish' | 'wait' | 'ask' | 'escalate' | 'error'; tool: string | null; args: unknown; ok: boolean; summary: string; result?: unknown }

export type ToolCtx = {
  orgId: string; caseId: string; agent: string
  /** The person the case is acting for (who opened it); null when the system opened it. Permissions are checked against this person. */
  userId: string | null
  /** Case state and subject, as stored. Tools read what they need from the database themselves, scoped to orgId. */
  subject: { type: string; id: string }
  /** The service client of the host application. Opaque here; tools cast it. Every query MUST be scoped by orgId. */
  db: unknown
}
export type ToolOutput = { summary: string; data?: unknown; evidence?: EvidenceRef[] }
export type ToolDef<A = unknown> = {
  name: string
  description: string
  /** read: no side effect, runs in preview too. write: changes something or sends something, so it only runs when the agent is live. */
  access: 'read' | 'write'
  /** The permission the acting person needs (checked on every call, from the server, never from model output). */
  perm?: string
  /** A write tool that may run for a case the system opened (no acting person), e.g. reusing an already approved mapping. Leave false for anything that needs a person's authority. */
  systemAllowed?: boolean
  args: z.ZodType<A>
  /** Idempotency key for a write tool. Default: the case, the tool and the arguments. */
  key?: (args: A, ctx: ToolCtx) => string
  /** Looked at again immediately before a write, with fresh data. Return ok:false to stop (the situation changed since the agent decided). */
  recheck?: (ctx: ToolCtx, args: A) => Promise<{ ok: true } | { ok: false; reason: string }>
  run: (ctx: ToolCtx, args: A) => Promise<ToolOutput>
}
export type AgentDef = {
  key: string
  title: string
  /** What the agent is for, in the words it is given every step. */
  instructions: string
  tools: ToolDef<any>[]  // eslint-disable-line @typescript-eslint/no-explicit-any
  /**
   * Checked against the database before a case is allowed to finish as "resolved". What the model says it did is never enough:
   * when this returns ok:false the case is escalated to its owner with the reason, and the evidence stays.
   */
  verifyResolved?: (ctx: ToolCtx) => Promise<{ ok: true } | { ok: false; reason: string }>
}

export type Decision =
  | { action: 'tool'; tool: string; args: unknown }
  | { action: 'finish'; outcome: 'resolved' | 'awaiting_evidence' | 'awaiting_approval' | 'escalated'; summary: string; next_action?: string }
  | { action: 'wait'; event: string; summary: string; resume_at?: string }
  | { action: 'ask'; question: string }

/** The model asked for the next move. input.deadline is an epoch ms the model call must respect. */
export type Decide = (input: { system: string; user: string; deadline: number }) => Promise<{ ok: true; text: string } | { ok: false; reason: string }>

/** What the runner needs from storage. The application implements it over Supabase; tests implement it over a database connection. */
export type AgentStore = {
  loadCase(caseId: string): Promise<CaseRow | null>
  loadSettings(orgId: string, agent: string): Promise<AgentSettings | null>
  claim(caseId: string, worker: string, leaseSeconds: number): Promise<boolean>
  release(caseId: string, worker: string, p: {
    status: CaseStatus; outcome: string; nextAction: string | null; awaitingEvent: string | null; nextEventAt: string | null
    state: Record<string, unknown>; evidence: Record<string, unknown>[]; steps: number; tokens: number; followups: number
  }): Promise<boolean>
  maxSeq(caseId: string): Promise<number>
  addStep(s: { orgId: string; caseId: string; runId: string; seq: number; kind: StepRow['kind']; tool?: string | null; args?: unknown; ok: boolean; summary: string; result?: unknown; tokens: number; ms: number }): Promise<void>
  recentSteps(caseId: string, n: number): Promise<StepRow[]>
  claimAction(orgId: string, caseId: string, tool: string, args: unknown, key: string, status: 'proposed' | 'claimed'): Promise<{ id: string; fresh: boolean; status: string; result: unknown }>
  promoteAction(actionId: string): Promise<boolean>
  finishAction(actionId: string, status: 'applied' | 'failed' | 'blocked', result: unknown, reason?: string): Promise<void>
  userCan(orgId: string, userId: string, perm: string): Promise<boolean>
  notify(orgId: string, userId: string | null, title: string, body: string, link: string | null): Promise<void>
  dueCases(limit: number): Promise<{ case_id: string; org_id: string; agent: string }[]>
}
