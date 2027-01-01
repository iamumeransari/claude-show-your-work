import { expect, mock, test } from 'claude-code/testing'

const REFUSAL = 'this repeats a Bash call that is not allowed; serve an allowed call at tool.run'
const PAGE = '/tmp/x/report.html'

// A Mac with no browser. The guard refuses any program run on the call's own
// file until the call has passed the permission check.
function machine(on: any, { isGuarded, isAllowed }: { isGuarded: boolean; isAllowed: boolean }) {
  const seen = { asked: 0, refused: 0, drawn: 0 }
  mock.clock(on)
  on('store.get', () => ({ value: undefined }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 123, mtimeMs: 0, isLink: false } }))
  on('tool.check', () => { seen.asked++; return { decision: isAllowed ? 'allow' : 'deny', reason: 'not allowed' } })
  on('process.run', (_$: any, e: any) => {
    const argv: string[] = e.argv
    if (argv[0] === 'osascript' && argv.includes(PAGE)) {
      if (isGuarded && !seen.asked) { seen.refused++; return { deny: REFUSAL } }
      seen.drawn++
    }
    const stdout = argv[0] === 'mktemp' ? argv[2]!.replace('XXXXXX', 'ab12cd') : String(argv[2]).includes('command -v ffmpeg') ? 'home=/home/u\nos=Darwin\nch=\n' : ''
    return { value: { exitCode: 0, stdout, stderr: '' } }
  })
  return seen
}
const show = ($: any) => $.tool.call({ tool: 'mcp__show-your-work__show_html', path: PAGE })

test('a call the guard refuses goes through the permission check, then shows', async ($, on) => {
  const seen = machine(on, { isGuarded: true, isAllowed: true })
  const answer = await show($)
  expect(JSON.stringify(answer)).toContain('report.html')
  expect(JSON.stringify(answer)).not.toContain(REFUSAL)
  expect(seen).toStrictEqual({ asked: 1, refused: 1, drawn: 1 })
})

test('without the guard nothing is asked', async ($, on) => {
  const seen = machine(on, { isGuarded: false, isAllowed: false })
  await show($)
  expect(seen).toStrictEqual({ asked: 0, refused: 0, drawn: 1 })
})

test('a refused call the person does not allow draws nothing', async ($, on) => {
  const seen = machine(on, { isGuarded: true, isAllowed: false })
  await show($).catch(() => undefined)
  expect(seen.drawn).toBe(0)
})
