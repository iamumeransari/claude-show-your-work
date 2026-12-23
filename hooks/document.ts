// Documents shown as pages: a PDF rasterized a page at a time, and Markdown
// or a Mermaid file printed to a PDF first, through the same pages. The
// page's HTML is built here from escaped text only; the only script it runs
// is the plugin's own pinned copy of Mermaid, offline.
import type { EngineInterface } from 'claude-code'

import type { Shown } from '../types'

import { fileUrl, runTool, state } from './state'

export const DOCUMENT = /\.(pdf|md|markdown|mmd|mermaid)$/i
export const isDocument = (path: string) => DOCUMENT.test(path)
export const isPrinted = (path: string) => /\.(md|markdown|mmd|mermaid)$/i.test(path)

// A page's width in pixels: portrait paper fits any card, and the terminal
// never enlarges a picture, so one size serves every window.
export const PAGE_WIDTH = 1100
export const DOC_TIMEOUT_MS = 30000
export const POPPLER_TIMEOUT_MS = 60000
export const MD_MAX_BYTES = 33_554_432
export const DOC_MAX_PAGES = 100

// ── Markdown to HTML, escaped first ───────────────────────────────────────

const escapeText = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// An image's source is an embedded picture, a web address or a file beside the
// document (the page's base is the document's folder); any other scheme is refused.
const imageSrc = (src: string) =>
  /^data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/i.test(src) || /^https?:\/\//i.test(src) || !/^[a-z][a-z0-9+.-]*:/i.test(src) || /^[A-Za-z]:[\\/]/.test(src)

const inline = (raw: string, refs: Map<string, string> = new Map()) => {
  // Finished tags are put aside, so no later rule reads or cuts into one.
  const tags: string[] = []
  const aside = (tag: string) => `\uE000${tags.push(tag) - 1}\uE001`
  const isAside = /\uE000\d+\uE001/g
  const bare = (text: string) => text.replace(isAside, '').replace(/[\uE000\uE001]/g, '')
  let t = escapeText(bare(raw))
  t = t.replace(/`([^`]+)`/g, (_m, code: string) => aside(`<code>${code}</code>`))
  // Images go first, so a link never takes the brackets of one. ![alt](src),
  // ![alt][ref] and ![alt] with [ref]: src defined anywhere in the document.
  const img = (alt: string, src: string | undefined) =>
    src && imageSrc(src) ? aside(`<img src="${bare(src.replace(/\s/g, ''))}" alt="${bare(alt)}">`) : alt
  t = t.replace(/!\[([^\]]*)\]\(\s*(?:&lt;)?([^)\s]+?)(?:&gt;)?(?:\s+&quot;[^)]*&quot;)?\s*\)/g, (_m, alt: string, src: string) => img(alt, src))
  t = t.replace(/!\[([^\]]*)\]\[([^\]]*)\]/g, (_m, alt: string, ref: string) => img(alt, refs.get((ref || alt).toLowerCase())))
  t = t.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
  t = t.replace(/\*([^*]+)\*/g, '<i>$1</i>')
  // A link's target is a page or a file only: anything with a scheme another
  // than http(s), and any scheme a browser might act on, is refused.
  t = t.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label: string, href: string) =>
    /^https?:\/\//i.test(href) ? `${aside(`<a href="${bare(href).replace(/<[^>]*>/g, '')}">`)}${label}</a>` : label)
  return t.replace(isAside, at => tags[Number(at.slice(1, -1))]!)
}

export function markdownBody(text: string): string {
  return parseMarkdown(text).body
}

function parseMarkdown(text: string): { body: string; diagrams: string[] } {
  const diagrams: string[] = []
  // Reference definitions ([ref]: <src>, as Google Docs exports images) are
  // gathered first and left out of the page.
  const refs = new Map<string, string>()
  const body = text.replace(/\r\n/g, '\n').replace(/^ {0,3}\[([^\]]+)\]:[ \t]*<?([^>\s]+)>?(?:[ \t]+"[^"\n]*")?[ \t]*$/gm, (_m, ref: string, src: string) => {
    refs.set(ref.toLowerCase(), escapeText(src)); return ''
  })

  const out: string[] = []
  let codeLines: string[] | null = null
  let codeKind = ''
  let inQuote = false
  let list: 'ul' | 'ol' | null = null
  let listItems: string[] = []
  const closeList = () => { if (list) { out.push(`<${list}>${listItems.join('')}</${list}>`); list = null; listItems = [] } }
  const cells = (row: string) => row.replace(/^\||\|$/g, '').split('|').map(c => c.trim())
  const lines = body.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i]!.trim()
    if (s.startsWith('```')) {
      closeList()
      if (inQuote) { out.push('</blockquote>'); inQuote = false }
      if (codeLines !== null) {
        if (codeKind === 'mermaid') { diagrams.push(codeLines.join('\n')); out.push(`<div class="mmd" data-i="${diagrams.length - 1}"></div>`) }
        else out.push(`<pre><code>${codeLines.map(escapeText).join('\n')}</code></pre>`)
        codeLines = null
      } else { codeLines = []; codeKind = s.slice(3).trim().toLowerCase() }
      continue
    }
    if (codeLines !== null) { codeLines.push(lines[i]!); continue }
    const head = /^(#{1,6})\s+(.*)$/.exec(s)
    if (head) { closeList(); if (inQuote) { out.push('</blockquote>'); inQuote = false } out.push(`<h${head[1]!.length}>${inline(head[2]!, refs)}</h${head[1]!.length}>`); continue }
    // A table: a header row, a --- row, at least one body row.
    const isRow = (l: string) => /^\|.*\|$/.test(l)
    if (isRow(s) && /^\|[\s:|-]+\|$/.test(lines[i + 1]?.trim() ?? '') && lines[i + 2] !== undefined && isRow(lines[i + 2]!.trim())) {
      closeList()
      const head = cells(s)
      const rows: string[][] = []
      let k = i + 2
      while (k < lines.length && isRow(lines[k]!.trim())) { rows.push(cells(lines[k]!.trim())); k++ }
      out.push(`<table><thead><tr>${head.map(c => `<th>${inline(c, refs)}</th>`).join('')}</tr></thead><tbody>`)
      for (const r of rows) out.push(`<tr>${r.map(c => `<td>${inline(c, refs)}</td>`).join('')}</tr>`)
      out.push('</tbody></table>')
      i = k - 1
      continue
    }
    const li = /^[-*]\s+(.*)$/.exec(s)
    if (li) {
      if (inQuote) { out.push('</blockquote>'); inQuote = false }
      if (list !== 'ul') { closeList(); list = 'ul' }
      listItems.push(`<li>${inline(li[1]!, refs)}</li>`)
      continue
    }
    const oi = /^\d+\.\s+(.*)$/.exec(s)
    if (oi) {
      if (inQuote) { out.push('</blockquote>'); inQuote = false }
      if (list !== 'ol') { closeList(); list = 'ol' }
      listItems.push(`<li>${inline(oi[1]!, refs)}</li>`)
      continue
    }
    if (s.startsWith('>')) {
      closeList()
      if (!inQuote) { out.push('<blockquote>'); inQuote = true }
      out.push(`${inline(s.replace(/^>\s?/, ''), refs)}<br>`)
      continue
    }
    if (inQuote) { out.push('</blockquote>'); inQuote = false }
    if (s === '---') { closeList(); out.push('<hr>'); continue }
    if (!s) { closeList(); continue }
    closeList()
    out.push(`<p>${inline(s, refs)}</p>`)
  }
  closeList()
  if (inQuote) out.push('</blockquote>')
  if (codeLines !== null) out.push(`<pre><code>${codeLines.map(escapeText).join('\n')}</code></pre>`)
  return { body: out.join('\n'), diagrams }
}

// ── The printed page ──────────────────────────────────────────────────────

const scriptJson = (xs: string[]) =>
  JSON.stringify(xs).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')

export function documentHtml(text: string, title: string, base: string, mermaidPath: string, bare = false): string {
  const parsed = bare ? { body: '<div class="mmd wide" data-i="0"></div>', diagrams: [text] } : parseMarkdown(text)
  const body = parsed.body
  const graphs = scriptJson(parsed.diagrams)
  const fontDir = mermaidPath.replace(/[^/\\]*$/, '')
  const doc = `<!doctype html><meta charset="utf-8"><title>${escapeText(title)}</title>
<base href="${fileUrl(base)}">
<style>@page{margin:22mm 24mm}
@font-face{font-family:Nunito;font-weight:200 1000;font-display:block;src:url("${fileUrl(fontDir)}nunito-latin.woff2") format("woff2");unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD}
@font-face{font-family:Nunito;font-weight:200 1000;font-display:block;src:url("${fileUrl(fontDir)}nunito-latin-ext.woff2") format("woff2");unicode-range:U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF}
:root{--ink:#14161a;--dim:#5d6573;--line:#e4e7eb;--wash:#f4f5f7}
html{-webkit-text-size-adjust:100%}
body{font:16px/1.7 Nunito,-apple-system,'Segoe UI',Helvetica,sans-serif;margin:0 auto;padding:56px 72px 64px;max-width:860px;box-sizing:border-box;color:var(--ink);-webkit-font-smoothing:antialiased;${bare ? 'text-align:center' : ''}}
@media print{body{padding:0;max-width:none;margin:0}}
h1,h2,h3,h4{font-weight:800;line-height:1.18;letter-spacing:-.015em;margin:2em 0 .55em;break-after:avoid}
h1{font-size:3em;line-height:1.05;letter-spacing:-.03em;margin:0 0 .45em}
h1+p{font-size:1.2em;line-height:1.55;color:var(--dim);margin-bottom:1.6em}
h2{font-size:1.7em}h3{font-size:1.25em}h4{font-size:1.05em}
p{margin:.85em 0}
ul,ol{margin:.9em 0;padding-left:1.4em}li{margin:.4em 0}
img{display:block;max-width:100%;height:auto;border-radius:4px;border:1px solid var(--line);margin:1.6em 0;break-inside:avoid}
pre{background:var(--wash);padding:16px 18px;border-radius:4px;font:13px/1.6 ui-monospace,'Cascadia Mono',Menlo,monospace;white-space:pre-wrap;overflow-x:auto;margin:1.4em 0}
code{font:.88em ui-monospace,'Cascadia Mono',Menlo,monospace;background:var(--wash);border-radius:4px;padding:.12em .38em}
pre code{background:none;padding:0;font-size:1em}
blockquote{margin:1.6em 0;padding:.1em 0 .1em 1.1em;border-left:3px solid var(--ink);font-size:1.2em;line-height:1.5;font-weight:600}
table{border-collapse:collapse;width:100%;margin:1.4em 0;font-variant-numeric:tabular-nums}
th,td{padding:10px 12px;text-align:left;border-bottom:1px solid var(--line)}th{font-weight:800;border-bottom:1.5px solid var(--ink)}
td:not(:first-child),th:not(:first-child){text-align:right}
a{color:#0b57d0;text-decoration:none}a:hover{text-decoration:underline}
hr{border:0;border-top:1px solid var(--line);margin:2.2em 0}
.mmd{margin:1.4em 0}.mmd.wide{margin:0}.mmd svg{max-width:100%}</style>
${body}
<script src="${fileUrl(mermaidPath)}"></script>
<script>mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:'neutral'});
const G=${graphs};const all=[...document.querySelectorAll('.mmd')];
(async()=>{for(const el of all){try{el.innerHTML=(await mermaid.render('m'+el.dataset.i,G[+el.dataset.i])).svg}catch(e){el.innerHTML='<pre class="mmd-error"></pre>';el.dataset.error=String(e)}el.removeAttribute('data-i')}
const ok=!document.querySelector('.mmd-error');document.documentElement.setAttribute('data-syw-document',ok?'ready':'error');document.title='R'+all.length+(ok?'':'E')})()</script>`
  return doc
}

// ── The commands that make the pages ──────────────────────────────────────

export const pdfInfoArgv = (pdfinfo: string, pdf: string) => [pdfinfo, pdf]
export const pdfPageArgv = (pdftoppm: string, pdf: string, dir: string, page: number, width = PAGE_WIDTH) => [
  pdftoppm, '-png', '-scale-to-x', String(width), '-scale-to-y', '-1',
  '-f', String(page), '-l', String(page), '-singlefile', pdf,
  `${dir}/p${String(page).padStart(5, '0')}`,
]
// The print run prints the page and returns its rendered DOM in the same
// load, through a profile of the plugin's own: the person's profile is never
// touched, and the readiness verdict is about the very page that printed.
export const docPrintArgv = (chrome: string, html: string, pdf: string) => [
  chrome, '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--user-data-dir=${pdf}.profile`, '--virtual-time-budget=8000',
  `--print-to-pdf=${pdf}`, '--no-pdf-header-footer', '--dump-dom', html,
]

// How a document's preparation failed, in words the person and Claude get.
export const docErrorOf = (why: string, name: string) => {
  if (why === 'poppler') return { kind: 'other' as const, message: `documents need poppler's pdftoppm and pdfinfo, which aren't installed. Install them (for example \`sudo apt install poppler-utils\` or \`brew install poppler\`), restart Claude Code, then show ${name} again.` }
  if (why === 'chrome') return { kind: 'other' as const, message: `markdown documents need Chrome or Chromium, and none was found. Install one, or set SHOW_YOUR_WORK_BROWSER to the full path of another Chromium-based browser, restart Claude Code, then show ${name} again.` }
  if (why === 'pages') return { kind: 'other' as const, message: `${name} has more than ${DOC_MAX_PAGES} pages, more than the player shows. Show a shorter extract of it instead.` }
  if (why === 'mermaid') return { kind: 'other' as const, message: `${name} has a Mermaid diagram that could not be drawn, so the document was not shown. Fix the diagram's syntax and show it again.` }
  return { kind: 'other' as const, message: `${name} couldn't be read as a document: ${why}` }
}

// Reads the page count out of pdfinfo's output.
export function docPageCount(facts: string): number {
  const m = /^Pages:\s+(\d+)/m.exec(facts)
  return m ? Number(m[1]) : 0
}

// The page as text after printing. The page's own script marks the document
// element 'ready' once every diagram holder has been drawn (or 'error' when
// one failed); no marker means the script never ran. Reading loose text here
// would let a person's own words fake a verdict.
export const domIsReady = (dom: string) => dom.includes('data-syw-document="ready"')
export const domHasError = (dom: string) => dom.includes('data-syw-document="error"')

// ── Preparing a document ──────────────────────────────────────────────────

import { canRender, pagePdfArgv } from './engine'
import { exists, identityOf, isGone, keyOf, pngSize } from './media'

// The rendered page's look. Bump this when documentHtml's output changes:
// the cache folder's name carries it, so every file re-renders once with the
// new look while the old folders wait for the week-old cleanup.
const DOC_STYLE = 'v4'

function mermaidAsset($: EngineInterface) { return `${$.plugin.root}/assets/vendor/mermaid.min.js` }

// One document, prepared once per file: page one is rasterized now, the rest
// when they are asked for (see pageAt). The printed PDF of a Markdown file is
// built beside its pages and moved into place whole.
let docAttempt = 0
const docSession = Math.random().toString(36).slice(2)

export async function prepareDocument($: EngineInterface, real: string, title: string, originOf?: string): Promise<Shown> {
  const name = real.split('/').pop() || real
  if (!(await exists($, state.pdftoppm)) || !(await exists($, state.pdfinfo))) throw new Error(docErrorOf('poppler', name).message)
  const printed = isPrinted(real)
  if (printed && !canRender()) throw new Error(docErrorOf('chrome', name).message)

  const id = ((await identityOf($, originOf ?? real).catch(() => undefined) ?? keyOf(originOf ?? real)).slice(0, 10))
  const dir = `${state.TMP}/d-${DOC_STYLE}-${id}`
  const html = `${dir}.html`
  const pdf = printed ? `${dir}.pdf` : real
  const first = `${dir}/f00001.png`
  // This attempt's own names: two preparations of one file never write where
  // the other writes (the attempt map in sound.ts is the same pattern).
  const attempt = docSession + Date.now().toString(36) + (docAttempt += 1).toString(36)

  const facts = await runTool($, pdfInfoArgv(state.pdfinfo, printed ? `${pdf}` : real))
  // A printed document has no PDF yet on its first show; the count comes after
  // the print. A PDF file's count is known up front.
  let count = 0
  if (facts.exitCode === 0) count = docPageCount(facts.stdout)
  if (!printed && (facts.exitCode !== 0 || count < 1)) throw new Error(docErrorOf('PDF is unreadable, empty or password protected', name).message)
  if (count > DOC_MAX_PAGES) throw new Error(docErrorOf('pages', name).message)

  if (await isGone($, first)) {
    if (printed) {
      const text = String(await $.fs.read(real).catch(() => {
        throw new Error(docErrorOf('could not be read', name).message)
      }))
      if (text.length > MD_MAX_BYTES) throw new Error(docErrorOf(`is larger than the ${MD_MAX_BYTES >> 20} MiB the player prints`, name).message)
      const base = real.slice(0, real.lastIndexOf('/'))
      const partHtml = `${dir}.${attempt}.html`
      const partPdf = `${dir}.${attempt}.part.pdf`
      await $.fs.write(partHtml, documentHtml(text, title, base, mermaidAsset($), /\.(mmd|mermaid)$/i.test(real)))
      const print = await runTool($, pagePdfArgv($, partHtml, partPdf), { timeoutMs: DOC_TIMEOUT_MS })
      await runTool($, ['rm', '-rf', '--', `${partPdf}.profile`]).catch(() => undefined)
      if (print.exitCode !== 0) throw new Error(docErrorOf(`the browser could not print it (${print.stderr.trim().slice(0, 120)})`, name).message)
      if (domHasError(print.stdout) || !domIsReady(print.stdout)) throw new Error(docErrorOf('mermaid', name).message)
      if ((await runTool($, ['mv', '-f', partPdf, pdf])).exitCode !== 0) throw new Error(docErrorOf('could not be finished', name).message)
      if ((await runTool($, ['mv', '-f', partHtml, html])).exitCode !== 0) throw new Error(docErrorOf('could not be finished', name).message)
      const printedFacts = await runTool($, pdfInfoArgv(state.pdfinfo, pdf))
      const printedCount = docPageCount(printedFacts.stdout)
      if (printedFacts.exitCode !== 0 || printedCount < 1) throw new Error(docErrorOf('was printed with no pages', name).message)
      if (printedCount > DOC_MAX_PAGES) throw new Error(docErrorOf('pages', name).message)
      count = printedCount
    }
    await runTool($, ['mkdir', '-p', dir])
    const moved1 = await rasterPage($, pdf, dir, 1)
    if (moved1 !== first) throw new Error(docErrorOf('poppler could not rasterize page 1', name).message)
  }
  const size = await pngSize($, first)
  return {
    kind: 'document', path: first, source: real, width: size.width, height: size.height,
    title, generation: ++state.generation, pages: { dir, count, pdf },
    ...(printed ? { documentOpen: html } : {}),
  }
}

// The rendered page a document opens, refreshed using the current generator
// even when the card itself was saved before the plugin was reloaded.
export async function documentView($: EngineInterface, media: Shown): Promise<string | null> {
  const source = media.origin ?? media.source
  if (!source) return null
  const fresh = await prepareDocument($, source, media.title)
  return fresh.documentOpen ?? null
}

// The raster of one page, made when it is first asked for. A printed document
// rasterizes from its own printed PDF, not from the Markdown or Mermaid file:
// poppler cannot read those. Pages sit beside each other in the document's
// own folder, so the week-old cleanup takes the whole document together.
export async function docPage($: EngineInterface, media: Shown, page: number): Promise<string | null> {
  const pages = media.pages
  const pdf = pages?.pdf ?? media.source
  if (!pages || !pdf) return null
  const at = Math.max(0, Math.min(page, pages.count - 1))
  const file = `${pages.dir}/f${String(at + 1).padStart(5, '0')}.png`
  if (!(await exists($, file))) return await rasterPage($, pdf, pages.dir, at + 1) === file ? file : null
  return file
}

// Renders one page to a side name and moves it into place whole: a render
// that dies midway never leaves a half-written page behind as a cached page.
async function rasterPage($: EngineInterface, pdf: string, dir: string, page: number): Promise<string | null> {
  await runTool($, ['mkdir', '-p', dir]).catch(() => undefined)
  const final = `${dir}/f${String(page).padStart(5, '0')}.png`
  const part = `${dir}/p${String(page).padStart(5, '0')}`
  const made = await runTool($, pdfPageArgv(state.pdftoppm, pdf, dir, page), { timeoutMs: POPPLER_TIMEOUT_MS })
  if (made.exitCode !== 0) return null
  if ((await runTool($, ['mv', '-f', `${part}.png`, final])).exitCode !== 0) return null
  return (await isGone($, final)) ? null : final
}
