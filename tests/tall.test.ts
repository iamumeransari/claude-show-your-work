import { expect, test } from 'claude-code/testing'

import { screensOf, tallOf } from '../hooks/tall'

// A 1280×2400 page in three parts, as splitTall leaves it in the result.
const split = { cuts: [{ top: 0, bottom: 800 }, { top: 800, bottom: 1600 }, { top: 1600, bottom: 2400 }], width: 1280, wide: 1280 }
const page = (name: string) => ({
  kind: 'image' as const, path: `/tmp/${name}-small.png`, source: `/tmp/${name}.png`, width: 640, height: 1200, title: name, generation: 1,
  whole: { path: `/tmp/${name}.png`, width: 1280, height: 2400 },
})
const partFile = (name: string, n: number) => tallOf(page(name), split).parts[n - 1]!.path

function machine(on: any, isThere: (path: string) => boolean = () => true) {
  const runs: string[][] = []
  on('store.get', () => ({ value: undefined }))
  on('fs.list', () => ({ value: [] }))
  on('fs.stat', (_$: any, e: any) => (isThere(String(e.path)) ? { value: { kind: 'file', size: 100, mtimeMs: 0, isLink: false } } : { deny: 'ENOENT' }))
  on('process.run', (_$: any, e: any) => { runs.push(e.argv); return { value: { exitCode: 0, stdout: '', stderr: '' } } })
  return runs
}
async function mount($: any, id: string, shown: unknown) {
  return $.ui.mount({
    plugin: 'show-your-work', surface: 'terminal', component: 'ToolResult', requestId: id,
    props: { tool_use_id: id, tool: 'mcp__show-your-work__show_image', output: `Shown.\nshow-your-work:${JSON.stringify(shown)}`, isErrored: false },
    viewport: { columns: 200, rows: 60 },
  } as any)
}
const press = async (m: any, key: string) => { await m.press({ key }); await m.redraw(); return JSON.stringify(await m.drawn()) }

test('a tall page shows one part beside its overview, and steps', async ($: any, on: any) => {
  machine(on)
  const m = await mount($, 't1', { ...page('page'), split })
  const first = JSON.stringify(await m.drawn())
  expect(first).toContain('1 of 3')
  expect(first).toContain(partFile('page', 1))
  expect(first).toContain(tallOf(page('page'), split).strip.path)
  expect(await press(m, 'next')).toContain(partFile('page', 2))
  const last = await press(m, 'part-2')
  expect(last).toContain('3 of 3')
  expect(last).toContain(partFile('page', 3))
  expect(await press(m, 'next')).toContain('3 of 3')
})

test('switching to the original keeps the same part', async ($: any, on: any) => {
  machine(on)
  const m = await mount($, 't2', { ...page('after'), split, compare: page('before') })
  await press(m, 'next')
  const tree = await press(m, 'side-before')
  expect(tree).toContain(partFile('before', 2))
  expect(tree).toContain('2 of 3')
})

test('stepping never moves the picture, even to a shorter last part', async ($: any, on: any) => {
  machine(on)
  const short = { ...split, cuts: [{ top: 0, bottom: 900 }, { top: 900, bottom: 1800 }, { top: 1800, bottom: 2400 }] }
  const m = await mount($, 't3', { ...page('page'), split: short })
  const columns = (tree: string) => /"columns":(\d+),"rows":\d+,"alt":"\[image/.exec(tree)?.[1]
  const first = JSON.stringify(await m.drawn())
  await press(m, 'next')
  const last = await press(m, 'next')
  expect(columns(last)).toBe(columns(first))
})

test('several screens step through as one, each with its own parts', async ($: any, on: any) => {
  machine(on)
  const phone = { kind: 'image', path: '/tmp/phone.png', source: '/tmp/phone.png', width: 1170, height: 2532, title: 'Phone', generation: 1 }
  const m = await mount($, 't4', { ...phone, screens: [phone, { ...page('page'), split }] })
  const first = JSON.stringify(await m.drawn())
  expect(first).toContain('1 of 4')
  expect(first).toContain('Phone')
  expect(await press(m, 'next')).toContain(partFile('page', 1))
})

test('parts cleared from the temp folder are cut again, not called expired', async ($: any, on: any) => {
  on('clock.sleep', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  const runs = machine(on, path => !path.includes('/s-'))
  const m = await mount($, 't5', { ...page('page'), split })
  const tree = JSON.stringify(await m.drawn())
  expect(tree).toContain('Loading')
  expect(tree).not.toContain('expired')
  for (let n = 0; n < 50 && !runs.some(argv => argv.includes('-filter_complex')); n++) await new Promise(r => (globalThis as any).setTimeout(r, 20))
  expect(runs.some(argv => argv.includes('-filter_complex'))).toBe(true)
})

test('screens are read from paths, objects or JSON text', () => {
  expect(screensOf(['/a.png', { path: '/b.png', title: 'Phone', compare: '/c.png' }, 3, null])).toEqual([{ path: '/a.png', title: undefined, compare: undefined, whole: undefined }, { path: '/b.png', title: 'Phone', compare: '/c.png', whole: undefined }])
  expect(screensOf('["/a.png"]').map(s => s.path)).toEqual(['/a.png'])
  expect(screensOf(undefined)).toEqual([])
})

test('a screen can ask to be kept whole (#45)', () => {
  expect(screensOf([{ path: '/a.png', whole: true }, { path: '/b.png', whole: false }])).toEqual([{ path: '/a.png', title: undefined, compare: undefined, whole: true }, { path: '/b.png', title: undefined, compare: undefined, whole: undefined }])
})
