import { describe, it, expect } from 'vitest'
import { sentence, group, type AuditRow } from '../../lib/audit-format'

const r = (id: number, action: string, entity: string, details: unknown, t = '2026-11-30T19:21:43Z', kind = 'system', actor: string | null = null): AuditRow =>
  ({ id, actor_id: actor, actor_kind: kind, action, entity, entity_id: 'abc12345', details, created_at: t })

describe('audit log wording', () => {
  it('reads an update as old → new', () => {
    expect(sentence(r(1, 'update', 'ai_model_configs', { changed: { priority: { new: 10, old: 110 }, updated_at: { new: 'x', old: 'y' } } }, undefined, 'tenant', 'u1')))
      .toBe('Changed AI model — order: 110 → 10')
  })
  it('names the file the agent received', () => {
    expect(sentence(r(2, 'agent.local_upload', 'agent_item', { status: 'extracted', filename: 'NEMUS (6).pdf' }))).toBe('Imported agent received'.replace('Imported', 'Import') + ' “NEMUS (6).pdf” (extracted)')
  })
  it('folds a burst of review items into one line', () => {
    const rows = [3, 2, 1].map(i => r(i, 'insert', 'match_exceptions', { row: { kind: 'low_confidence', detail: 'Closest match scored 59.4, below the 85 threshold' } }))
    const g = group(rows)
    expect(g).toHaveLength(1)
    expect(g[0].count).toBe(3)
    expect(g[0].text).toBe('3 × Chemist flagged for review')
  })
  it('keeps different people or actions apart', () => {
    const g = group([r(2, 'update', 'products', {}, undefined, 'tenant', 'u1'), r(1, 'update', 'products', {}, undefined, 'tenant', 'u2')])
    expect(g).toHaveLength(2)
  })
})
