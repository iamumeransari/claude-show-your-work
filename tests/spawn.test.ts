import { expect, test } from 'claude-code/testing'
import type { EngineInterface } from 'claude-code'

import { measureCells } from '../hooks/layout'
import { pngSize } from '../hooks/media'
import { isNewSize } from '../hooks/player'
import { state } from '../hooks/state'

const ONE_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII='
function machine(tty: string) {
  const runs: string[] = []
  const reads: unknown[] = []
  const fake = {
    fs: { read: async (_path: string, options: unknown) => { reads.push(options); return { base64: ONE_PNG } } },
    process: { run: async (argv: readonly string[]) => {
      const line = argv.join(' ')
      runs.push(line)
      return { exitCode: 0, stdout: line.includes('osascript') ? '2\n' : tty, stderr: '' }
    } },
  } as EngineInterface
  state.isMac = true
  return { fake, runs, reads }
}

test('the screen scale is asked for only when the cell may be in points', async () => {
  const pixels = machine('63 249 3984 1890')
  await measureCells(pixels.fake)
  expect(state.cell).toEqual({ width: 16, height: 30 })
  expect(pixels.runs.filter(r => r.includes('osascript')).length).toBe(0)
  const points = machine('63 249 1992 945')
  await measureCells(points.fake)
  expect(state.cell).toEqual({ width: 16, height: 30 })
  expect(points.runs.filter(r => r.includes('osascript')).length).toBe(1)
})

test('a picture is sized from its first bytes, with no program started', async () => {
  const m = machine('')
  expect(await pngSize(m.fake, '/tmp/a.png')).toEqual({ width: 1, height: 1 })
  expect(m.runs).toEqual([])
  expect(m.reads).toEqual([{ as: 'bytes', length: 33 }])
})

test('two views of different sizes each measure once, until one changes', () => {
  const asks = [['chat', '249x63'], ['full', '183x61'], ['chat', '249x63'], ['full', '183x61'], ['full', '120x40'], ['chat', '249x63']] as const
  expect(asks.map(([site, size]) => isNewSize(site, size))).toEqual([true, true, false, false, true, false])
})
