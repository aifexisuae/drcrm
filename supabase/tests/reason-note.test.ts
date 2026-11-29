import { describe, it, expect } from "vitest"
import { parseNote } from '../../lib/reasonNote'
const r="Nothing was imported. 4 product(s) are not in the product list: I09032 NEMINO 1000 TAB, I02144 SURECT CREAM 20GM, I02143 POVI 10 OINT 15GM, I24845 POVI -10 BEDBATH WIPES. Suggested matches (please confirm, then add as an alias of the product): I09032 NEMINO 1000 TAB → maybe F0049 NEMINO 1000 TABLET 1X10`S (Score 82; confirm the match.; match score 82/100); I02144 SURECT CREAM 20GM → maybe F0093 SURECT CREAM 20G (Name agrees; the unit price is 3.7% off (a scheme or discount may explain it).; match score 87.4/100). Add or import them under Products, then extract again."
describe('parseNote', () => {
  it('turns the long product note into rows with a match percentage', () => {
    const n = parseNote(r)!
    expect(n.rows).toHaveLength(4)
    expect(n.rows[0]).toMatchObject({ item: 'I09032 NEMINO 1000 TAB', match: 'F0049 NEMINO 1000 TABLET 1X10`S', pct: 82 })
    expect(n.rows[2].match).toBeUndefined()
  })
  it('leaves other notes alone', () => { expect(parseNote('The AI did not find any rows.')).toBeNull() })
})
