import { expect, test } from 'claude-code/testing'

import { gapsOf, isTall, partAtRow, placesIn, planCuts, scaleCuts, screenHeight, sharedGaps } from '../hooks/parts'

const COLUMNS = 64

function page(height: number, line = 16, gap = 8, from = 0): Uint8Array {
  const gray = new Uint8Array(COLUMNS * height).fill(250)
  for (let y = from; y < height; y++)
    if ((y - from) % (line + gap) < line) for (let x = 4; x < 60; x++) gray[y * COLUMNS + x] = (x * 37 + y * 91) % 200
  return gray
}
const isInk = (gray: Uint8Array, y: number) => gray.slice(y * COLUMNS, (y + 1) * COLUMNS).some(v => v < 240)

test('a tall page becomes screen-sized parts that cover it with nothing lost', () => {
  const cuts = planCuts(1280, 8000, gapsOf(page(8000), COLUMNS))
  expect(cuts.length).toBe(10)
  expect(cuts[0]!.top).toBe(0)
  expect(cuts.at(-1)!.bottom).toBe(8000)
  for (let i = 1; i < cuts.length; i++) expect(cuts[i]!.top).toBe(cuts[i - 1]!.bottom)
  for (const c of cuts) expect(c.bottom - c.top).toBeLessThanOrEqual(screenHeight(1280) * 1.1)
})

test('no line of text is cut where there is a blank band to cut at', () => {
  const gray = page(8000)
  for (const c of planCuts(1280, 8000, gapsOf(gray, COLUMNS)).slice(1)) {
    expect(isInk(gray, c.top)).toBe(false)
    expect(isInk(gray, c.top - 1)).toBe(false)
  }
})

test('a page with no blank band is still split, and the parts overlap', () => {
  const cuts = planCuts(1280, 8000, [])
  expect(cuts.length).toBeGreaterThan(9)
  for (let i = 1; i < cuts.length; i++) expect(cuts[i - 1]!.bottom - cuts[i]!.top).toBe(48)
  expect(cuts.at(-1)!.bottom).toBe(8000)
})

test('the stem rows of big letters are a worse cut than the space under them', () => {
  const gray = new Uint8Array(COLUMNS * 60).fill(250)
  for (let y = 10; y < 40; y++) for (let x = 0; x < COLUMNS; x++) if (x % 4 < 2) gray[y * COLUMNS + x] = 0
  const gaps = gapsOf(gray, COLUMNS)
  expect(gaps.find(g => g.top === 10)!.edges).toBeGreaterThan(20)
  expect(gaps.find(g => g.top === 40)!.edges).toBe(0)
})

test('one screen, a phone screen, a poster and a square stay whole', () => {
  const lines = (h: number) => gapsOf(page(h), COLUMNS)
  expect(planCuts(1440, 900, lines(900))).toEqual([])
  expect(planCuts(1170, 2532, lines(2532))).toEqual([])
  expect(planCuts(390, 844, lines(844))).toEqual([])
  expect(planCuts(1080, 1920, lines(1920))).toEqual([])
  expect(planCuts(1024, 1024, lines(1024))).toEqual([])
  expect(planCuts(1000, 2000, [])).toEqual([])
})

test('a page twice a desktop screen splits, and a long phone page splits by phone screens', () => {
  expect(planCuts(1280, 2400, gapsOf(page(2400), COLUMNS)).length).toBe(3)
  const phone = planCuts(1170, 9000, gapsOf(page(9000), COLUMNS))
  expect(phone.length).toBe(4)
})

test('a portrait app screenshot at an off width is one screen, not a long page', () => {
  // ~900-wide product screenshot, not a known phone width. It used to fall
  // through to the desktop rule and be sliced; now it stays whole.
  expect(planCuts(900, 1700, gapsOf(page(1700), COLUMNS))).toEqual([])
  expect(planCuts(1024, 2000, gapsOf(page(2000), COLUMNS))).toEqual([])
  // A genuinely long scroll at that width still splits.
  expect(planCuts(900, 4000, gapsOf(page(4000), COLUMNS)).length).toBeGreaterThan(1)
})

test('a 1440-wide phone screenshot stays whole, a 1440-wide page still splits (#45)', () => {
  // Android screenshots at device shapes (16:9 to 21:9). 1440 isn't a phone
  // width and is a common desktop width, so they used to be sliced like a page.
  expect(planCuts(1440, 2560, gapsOf(page(2560), COLUMNS))).toEqual([]) // 16:9
  expect(planCuts(1440, 2960, gapsOf(page(2960), COLUMNS))).toEqual([]) // 18.5:9
  expect(planCuts(1440, 3040, gapsOf(page(3040), COLUMNS))).toEqual([]) // 19:9
  expect(planCuts(1440, 3120, gapsOf(page(3120), COLUMNS))).toEqual([]) // 19.5:9
  expect(planCuts(1440, 3200, gapsOf(page(3200), COLUMNS))).toEqual([]) // 20:9
  // A contact sheet a little taller than one phone, but within a device width.
  expect(planCuts(1116, 2700, gapsOf(page(2700), COLUMNS))).toEqual([])
  // A real 1440-wide web page, not on a device shape, still splits.
  expect(planCuts(1440, 4600, gapsOf(page(4600), COLUMNS)).length).toBeGreaterThan(1)
  expect(planCuts(1440, 3000, gapsOf(page(3000), COLUMNS)).length).toBeGreaterThan(1)
})

test('the same cuts land at the same places on a side of another width', () => {
  expect(scaleCuts([{ top: 0, bottom: 800 }, { top: 800, bottom: 1600 }], 1280, 2560)).toEqual([{ top: 0, bottom: 1600 }, { top: 1600, bottom: 3200 }])
})

test('each overview row knows its part', () => {
  const cuts = [{ top: 0, bottom: 500 }, { top: 500, bottom: 1000 }]
  expect([0, 4, 5, 9].map(r => partAtRow(cuts, 1000, 10, r))).toEqual([0, 0, 1, 1])
})

test('several screens and their parts step through as one list', () => {
  expect(placesIn([3, 0, 1])).toEqual([{ screen: 0, part: 0 }, { screen: 0, part: 1 }, { screen: 0, part: 2 }, { screen: 1, part: 0 }, { screen: 2, part: 0 }])
})

test('a cut for two sides sits in a band that is blank on both', () => {
  const a = [{ top: 0, bottom: 20, edges: 0 }, { top: 100, bottom: 120, edges: 0 }]
  const b = [{ top: 110, bottom: 140, edges: 2 }]
  expect(sharedGaps(a, b, 500, 500)).toEqual([{ top: 110, bottom: 120, edges: 2 }, { top: 500, bottom: Number.POSITIVE_INFINITY, edges: 0 }])
  expect(sharedGaps(a, [], 500, 90)[0]).toEqual({ top: 100, bottom: 120, edges: 0 })
})

test('only a page past one screen is tall', () => {
  expect(isTall(1280, 8000)).toBe(true)
  expect(isTall(1280, 800)).toBe(false)
  expect(isTall(1170, 2532)).toBe(false)
})
