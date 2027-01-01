// A picture much taller than a screen, cut into screen-sized parts, and the
// place in a window that holds several of them.
import type { EngineInterface } from 'claude-code'

import type { Cut, Part, Shown, Split } from '../types'

import { runTool, state } from './state'
import { frameWidth, SIDEBAR } from './layout'
import { exists, keyOf } from './media'
import { gapsOf, isTall, placesIn, planCuts, scaleCuts, scaleGaps, sharedGaps } from './parts'
import type { Gap } from './parts'

// The overview beside a part, and the part numbers along it, in columns.
export const STRIP = 16
export const MARKS = 3
export const TALL_ROOM = STRIP + MARKS + 2
const STRIP_HEIGHT = 1800
const GRAY_COLUMNS = 96
const GRAY_MAX = 4_000_000

const wholeOf = (side: Shown): Part => side.whole ?? { path: side.path, width: side.width, height: side.height }

async function gapsIn($: EngineInterface, whole: Part): Promise<Gap[]> {
  if (whole.height * GRAY_COLUMNS > GRAY_MAX) return []
  state.generation += 1
  const raw = `${state.TMP}/gray-${state.generation}-${keyOf(whole.path)}`
  await runTool($, ['mkdir', '-p', state.TMP])
  const made = await runTool($, [state.ffmpeg, '-v', 'error', '-y', '-i', whole.path, '-vf', `scale=${GRAY_COLUMNS}:ih:flags=area,format=gray`, '-frames:v', '1', '-f', 'rawvideo', raw])
  if (made.exitCode !== 0) return []
  const { base64 } = await $.fs.read(raw, { as: 'bytes' }) as unknown as { base64?: string }
  void runTool($, ['rm', '-f', raw]).catch(() => undefined)
  return gapsOf(Uint8Array.from(atob(base64 ?? ''), c => c.charCodeAt(0)), GRAY_COLUMNS)
}

// A side's parts and its overview, by where they are kept.
export type Tall = { dir: string; cuts: Cut[]; parts: Part[]; strip: Part }
export function tallOf(side: Shown, plan: Split): Tall {
  const whole = wholeOf(side)
  const cuts = scaleCuts(plan.cuts, plan.width, whole.width)
  const bottom = cuts.at(-1)!.bottom
  const dir = `${state.TMP}/s-${keyOf(`${whole.path}|${plan.wide}|${JSON.stringify(cuts)}`)}`
  const height = Math.min(STRIP_HEIGHT, bottom)
  return {
    dir, cuts,
    parts: cuts.map((c, i) => ({ path: `${dir}/${i + 1}.png`, width: plan.wide, height: Math.round(((c.bottom - c.top) * plan.wide) / whole.width) })),
    strip: { path: `${dir}/strip.png`, width: Math.max(1, Math.round((whole.width * height) / bottom)), height },
  }
}

// Cut in a folder of its own and moved into place whole, so a draw never
// reads a part still being written.
const cutting = new Map<string, Promise<void>>()
export function cutParts($: EngineInterface, side: Shown, plan: Split): Promise<void> {
  const { dir, cuts, parts, strip } = tallOf(side, plan)
  const job = cutting.get(dir) ?? (async () => {
    if (await exists($, strip.path)) return
    state.generation += 1
    const made = `${dir}-${state.generation}`
    await runTool($, ['mkdir', '-p', made])
    const inMade = (p: Part) => p.path.replace(dir, made)
    const graph = [
      `[0:v]pad=iw:max(ih\\,${cuts.at(-1)!.bottom}):0:0:color=${SIDEBAR.replace('#', '0x')},split=${parts.length + 1}[s]${parts.map((_, i) => `[a${i}]`).join('')}`,
      ...cuts.map((c, i) => `[a${i}]crop=iw:${c.bottom - c.top}:0:${c.top},scale=${parts[i]!.width}:${parts[i]!.height}:flags=lanczos[p${i}]`),
      `[s]scale=${strip.width}:${strip.height}:flags=area[strip]`,
    ].join(';')
    const outputs = [...parts.flatMap((p, i) => ['-map', `[p${i}]`, '-frames:v', '1', inMade(p)]), '-map', '[strip]', '-frames:v', '1', inMade(strip)]
    const cut = await runTool($, [state.ffmpeg, '-v', 'error', '-y', '-i', wholeOf(side).path, '-filter_complex', graph, ...outputs])
    if (cut.exitCode !== 0) throw new Error(`could not split ${side.title}: ${cut.stderr.trim().slice(0, 200)}`)
    await runTool($, ['rm', '-rf', '--', dir])
    await runTool($, ['mv', made, dir])
  })().finally(() => cutting.delete(dir))
  cutting.set(dir, job)
  return job
}

// A tall page and its before side, cut at the same places. Anything else, and
// a page that can't be cut, comes back as it was.
export async function splitTall($: EngineInterface, shown: Shown, keepWhole = false): Promise<Shown> {
  const before = shown.compare
  // `whole` on the call keeps a tall picture in one piece, for a phone
  // screenshot or contact sheet the shape rules would otherwise slice (#45).
  if (keepWhole || shown.kind !== 'image' || (before && before.kind !== 'image')) return shown
  const ours = wholeOf(shown), theirs = before && wholeOf(before)
  const end = theirs ? Math.round((theirs.height * ours.width) / theirs.width) : 0
  const height = Math.max(ours.height, end)
  if (!isTall(ours.width, height) || !(await exists($, state.ffmpeg))) return shown
  try {
    const [mine, other] = await Promise.all([gapsIn($, ours), theirs ? gapsIn($, theirs) : []])
    const cuts = planCuts(ours.width, height, theirs ? sharedGaps(mine, scaleGaps(other, theirs.width, ours.width), ours.height, end) : mine)
    if (!cuts.length) return shown
    const tallest = Math.max(...cuts.map(c => c.bottom - c.top))
    const term = state.termSize && { ...state.termSize, columns: state.termSize.columns - TALL_ROOM }
    const wide = Math.max(ours.width, Math.min(frameWidth(ours.width, tallest, term, state.cell), ours.width * 2))
    const plan = { cuts, width: ours.width, wide }
    const made: Shown = { ...shown, whole: ours, split: plan, ...(before ? { compare: { ...before, whole: theirs } } : {}) }
    await Promise.all([cutParts($, made, plan), made.compare && cutParts($, made.compare, plan)])
    return made
  } catch {
    return shown
  }
}

export const placesOf = (shown: Shown) => placesIn((shown.screens ?? [shown]).map(s => s.split?.cuts.length ?? 0))

// One part as a picture of its own; Open still opens the whole page.
export function partOf(side: Shown, plan: Split, part: number): Shown {
  const whole = wholeOf(side)
  const one = tallOf(side, plan).parts[Math.min(part, plan.cuts.length - 1)]!
  return { ...side, ...one, source: one.path, origin: side.origin ?? side.source, whole, sourceWidth: whole.width, sourceHeight: whole.height }
}

// Several screens as handed in: { path, title?, compare? } or bare paths, as
// an array or the same array sent as JSON text.
export type Screen = { path: string; title?: string; compare?: string; whole?: boolean }
export function screensOf(value: unknown): Screen[] {
  if (typeof value === 'string') {
    try { return screensOf(JSON.parse(value)) } catch { return [] }
  }
  if (!Array.isArray(value)) return []
  const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
  const flag = (v: unknown) => (v === true ? true : undefined)
  return value.flatMap(v => {
    const one = (typeof v === 'string' ? { path: v } : v ?? {}) as Record<string, unknown>
    const path = text(one.path)
    return path ? [{ path, title: text(one.title), compare: text(one.compare), whole: flag(one.whole) }] : []
  })
}

// What one screen brings to the window; the report around it is shared.
export const screenOnly = ({ kind, path, source, origin, width, height, sourceWidth, sourceHeight, title, generation, compare, history, historyAt, whole, split: plan }: Shown): Shown =>
  ({ kind, path, source, origin, width, height, sourceWidth, sourceHeight, title, generation, compare, history, historyAt, whole, split: plan })
export const atScreen = (shown: Shown, screen: number): Shown => {
  const one = shown.screens?.[screen]
  return one ? { ...shown, compare: undefined, history: undefined, historyAt: undefined, whole: undefined, split: undefined, ...one } : shown
}
