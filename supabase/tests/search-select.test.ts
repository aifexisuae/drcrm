import { describe, it, expect } from 'vitest'
import { fuzzyScore } from '../../components/SearchSelect'

const docs = ['Dr Ramesh Kumar (D-1001)', 'Dr Ramya Shetty (D-1002)', 'Dr Suresh Rao (D-2040)', 'Dr Anita Desai (D-3005)']
const find = (q: string) => docs.map(d => ({ d, s: fuzzyScore(q, d) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s).map(x => x.d)

describe('doctor search', () => {
  it('finds by part of the name', () => { expect(find('ramesh')[0]).toBe(docs[0]); expect(find('sur')).toEqual([docs[2]]) })
  it('finds by code, with or without the dash', () => { expect(find('D-2040')).toEqual([docs[2]]); expect(find('2040')).toEqual([docs[2]]); expect(find('d1002')).toEqual([docs[1]]) })
  it('matches name and code words together, in any order', () => { expect(find('kumar 1001')).toEqual([docs[0]]); expect(find('1002 ramya')).toEqual([docs[1]]) })
  it('forgives one typo in a longer word', () => { expect(find('ramesh')[0]).toBe(docs[0]); expect(find('rameesh')).toContain(docs[0]); expect(find('anitha')).toContain(docs[3]) })
  it('returns nothing for unrelated text', () => { expect(find('xyzzy')).toEqual([]) })
  it('an empty box matches everything', () => { expect(find('')).toHaveLength(4) })
})
