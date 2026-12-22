import { describe, it, expect } from 'vitest'
import { searchMrs, type MrOption } from '@/lib/mr-search'

const all: MrOption[] = [
  { id: '1', code: 'MR-0007', name: 'Ravi Kumar', hqs: ['Bengaluru'] },
  { id: '2', code: 'MR-0031', name: 'Ravindra P.', hqs: ['Mysuru'] },
  { id: '3', code: 'MR-0012', name: 'Anil S.', hqs: ['Bengaluru', 'Mysuru'] },
  { id: '4', code: 'MR-0044', name: 'Praveen R.', hqs: ['Hubballi'] },
]
describe('MR search', () => {
  it('empty text shows the first few', () => expect(searchMrs(all, '', 2).map(m => m.id)).toEqual(['1', '2']))
  it('finds by code, any case', () => expect(searchMrs(all, 'mr-0012').map(m => m.id)).toEqual(['3']))
  it('finds by name start, best match first', () => expect(searchMrs(all, 'rav').map(m => m.id)).toEqual(['1', '2', '4']))
  it('finds by HQ / City', () => expect(searchMrs(all, 'mysuru').map(m => m.id).sort()).toEqual(['2', '3']))
  it('every word must match', () => expect(searchMrs(all, 'anil mysuru').map(m => m.id)).toEqual(['3']))
  it('no match gives nothing', () => expect(searchMrs(all, 'zzz')).toEqual([]))
  it('limits the list', () => expect(searchMrs(all, 'mr', 3)).toHaveLength(3))
})
