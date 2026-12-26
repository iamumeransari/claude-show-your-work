// The browser engine that draws pages: Chrome where there is one, else macOS's
// own WebKit, so a Mac needs nothing installed.
import type { EngineInterface } from 'claude-code'

import { state } from './state'
import { htmlArgv } from './media'
import { docPrintArgv } from './document'

export const canRender = () => state.isMac || !!state.chrome

export const webkitArgv = (root: string, kind: 'png' | 'pdf', page: string, out: string) => [
  'osascript', '-l', 'JavaScript', `${root}/assets/webkit.js`, kind, page, out,
]
export const pagePngArgv = ($: EngineInterface, page: string, png: string) =>
  state.chrome ? htmlArgv(state.chrome, page, png) : webkitArgv($.plugin.root, 'png', page, png)
export const pagePdfArgv = ($: EngineInterface, page: string, pdf: string) =>
  state.chrome ? docPrintArgv(state.chrome, page, pdf) : webkitArgv($.plugin.root, 'pdf', page, pdf)
