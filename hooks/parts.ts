import type { Cut } from '../types'

export type Gap = { top: number; bottom: number; edges: number }

const PHONE_WIDTHS = new Set([720, 750, 780, 786, 824, 828, 860, 1080, 1081, 1082, 1125, 1170, 1179, 1206, 1242, 1284, 1290, 1320])
const MIN_GAP = 4
const SAME = 2
const EDGE = 12
const OVERLAP = 0.06
const STRETCH = 1.1

// Widths of phone screenshots, in points and in pixels.
const isPhone = (width: number) => width <= 500 || PHONE_WIDTHS.has(width)

// A single screen is shown whole, never cut into parts: a phone, or any
// portrait capture no wider than a tablet or a design frame (DEVICE_MAX) and no
// more than ~2.6 of its own widths tall. Only a clearly longer scroll — a web
// page, a document — is split. At a desktop width (above DEVICE_MAX) one screen
// is short, so the same picture is a page past ~1.5 widths. App mockups exported
// at an unusual width used to miss the phone list, fall through to the desktop
// rule, and get sliced like a long page even though they are one screen.
const DEVICE_MAX = 1200
// Standard tall phone screen shapes, 16:9 through 21:9. A real phone screenshot
// lands on one of these; a web page almost never does. So a portrait capture on
// one of these shapes is one screen at any device-class width: an Android
// screenshot at 1440, a common desktop width, stays whole, while a 1440-wide
// page still splits (#45).
const DEVICE_RATIOS = [16 / 9, 18 / 9, 18.5 / 9, 19 / 9, 19.5 / 9, 20 / 9, 21 / 9]
const DEVICE_WIDTH_MAX = 2048
const isDeviceScreen = (width: number, height: number) =>
  width <= DEVICE_WIDTH_MAX && height >= width && DEVICE_RATIOS.some(r => Math.abs(height / width - r) <= 0.01)
const isSingleScreen = (width: number, height: number) =>
  isDeviceScreen(width, height) || height <= width * (width <= DEVICE_MAX ? 2.6 : 1.5)

// The height of the screen a page this wide was taken on.
export const screenHeight = (width: number) => Math.round(width * (isPhone(width) ? 2.17 : 0.625))

// Runs of rows that are all alike, where a cut goes through no text. `edges`
// counts colour changes along the run: a band crossing letters or a table has many.
export function gapsOf(gray: Uint8Array, columns: number): Gap[] {
  const rows = Math.floor(gray.length / columns)
  const isSame = (y: number) => {
    for (let x = 0; x < columns; x++) if (Math.abs(gray[y * columns + x]! - gray[(y - 1) * columns + x]!) > SAME) return false
    return true
  }
  const edges = (y: number) => {
    let n = 0
    for (let x = 1; x < columns; x++) if (Math.abs(gray[y * columns + x]! - gray[y * columns + x - 1]!) > EDGE) n++
    return n
  }
  const gaps: Gap[] = []
  let top = 0
  for (let y = 1; y <= rows; y++) {
    if (y < rows && isSame(y)) continue
    if (y - top >= MIN_GAP) gaps.push({ top, bottom: y, edges: edges(top) })
    top = y
  }
  return gaps
}

function cleanCut(gaps: Gap[], from: number, to: number, ideal: number, screen: number): number | null {
  let best: { y: number; cost: number } | null = null
  for (const g of gaps) {
    const margin = Math.min(12, Math.floor((g.bottom - g.top) / 2))
    const low = Math.max(g.top + margin, from), high = Math.min(g.bottom - margin, to)
    if (low > high) continue
    const y = Math.max(low, Math.min(high, Math.round(ideal)))
    const cost = Math.abs(y - ideal) / screen + Math.max(0, g.edges - 6) * 0.05 - Math.min(g.bottom - g.top, 40) * 0.01
    if (!best || cost < best.cost) best = { y, cost }
  }
  return best?.y ?? null
}

// Where to cut a tall page, or nothing for a picture best seen whole. A page
// with no clean band near a cut is cut anyway, its parts overlapping a little.
export function planCuts(width: number, height: number, gaps: Gap[]): Cut[] {
  const screen = screenHeight(width)
  const isPage = height > width * 2.6
  if (isSingleScreen(width, height)) return []
  const cuts: Cut[] = []
  for (let top = 0; top < height; ) {
    const left = height - top
    if (left <= screen * STRETCH) {
      cuts.push({ top, bottom: height })
      break
    }
    const ideal = top + left / Math.ceil(left / screen - (STRETCH - 1))
    const clean = cleanCut(gaps, top + Math.round(screen * 0.6), top + Math.round(screen * STRETCH), ideal, screen)
    if (clean === null && !isPage) return []
    const bottom = clean ?? top + screen
    cuts.push({ top, bottom })
    top = clean ?? bottom - Math.round(screen * OVERLAP)
  }
  return cuts.length > 1 ? cuts : []
}

export const scaleCuts = (cuts: Cut[], from: number, to: number): Cut[] =>
  from === to ? cuts : cuts.map(c => ({ top: Math.round((c.top * to) / from), bottom: Math.round((c.bottom * to) / from) }))

export const partAtRow = (cuts: Cut[], height: number, rows: number, row: number): number => {
  const y = ((row + 0.5) * height) / rows
  return Math.max(0, cuts.findLastIndex(c => c.top <= y))
}

// Several screens, and the parts of each tall one, as one list to step through.
export type Place = { screen: number; part: number }
export const placesIn = (partCounts: number[]): Place[] =>
  partCounts.flatMap((n, screen) => Array.from({ length: Math.max(1, n) }, (_, part) => ({ screen, part })))

const blankFrom = (top: number): Gap => ({ top, bottom: Number.POSITIVE_INFINITY, edges: 0 })

// Bands blank on both sides of a before and after, so one set of cuts serves both.
export function sharedGaps(a: Gap[], b: Gap[], endOfA: number, endOfB: number): Gap[] {
  const ours = [...a, blankFrom(endOfA)], other = [...b, blankFrom(endOfB)]
  const both: Gap[] = []
  for (const g of ours)
    for (const their of other) {
      const top = Math.max(g.top, their.top), bottom = Math.min(g.bottom, their.bottom)
      if (bottom - top >= MIN_GAP) both.push({ top, bottom, edges: Math.max(g.edges, their.edges) })
    }
  return both
}

export const scaleGaps = (gaps: Gap[], from: number, to: number): Gap[] =>
  from === to ? gaps : gaps.map(g => ({ ...g, top: Math.ceil((g.top * to) / from), bottom: Math.floor((g.bottom * to) / from) }))

export const isTall = (width: number, height: number) => planCuts(width, height, [blankFrom(0)]).length > 0
