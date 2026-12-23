// Draws a local page with macOS's own WebKit: osascript -l JavaScript webkit.js png|pdf <page> <out>
ObjC.import('WebKit')
ObjC.import('AppKit')

const until = (isDone, what) => {
  const end = Date.now() + 15000
  while (!isDone()) {
    if (Date.now() > end) throw new Error(`${what} took too long`)
    $.NSRunLoop.currentRunLoop.runModeBeforeDate($.NSDefaultRunLoopMode, $.NSDate.dateWithTimeIntervalSinceNow(0.01))
  }
}

// A page in a window nobody can see runs its animations only if WebKit takes it for visible.
function offScreen({ size }) {
  const window = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(-20000, -20000, size.width, size.height), 0, $.NSBackingStoreBuffered, false)
  window.alphaValue = 0
  window.ignoresMouseEvents = true
  window.orderBack(null)
  return window
}

function openPage(path) {
  const config = $.WKWebViewConfiguration.alloc.init
  config.websiteDataStore = $.WKWebsiteDataStore.nonPersistentDataStore
  const frame = $.NSMakeRect(0, 0, 1280, 800)
  const view = $.WKWebView.alloc.initWithFrameConfiguration(frame, config)
  if (view.respondsToSelector('_setWindowOcclusionDetectionEnabled:')) view._setWindowOcclusionDetectionEnabled(false)
  const window = offScreen(frame)
  window.contentView = view
  view.loadFileURLAllowingReadAccessToURL($.NSURL.fileURLWithPath(path), $.NSURL.fileURLWithPath('/'))
  until(() => !view.loading, 'loading the page')
  return { view, window, frame }
}

function verdictOf(view) {
  let got = null
  const ask = () => {
    got = null
    view.evaluateJavaScriptCompletionHandler("document.documentElement.getAttribute('data-syw-document') || ''", v => { got = { mark: ObjC.unwrap(v) } })
    until(() => got, 'reading the page')
    return got.mark
  }
  until(ask, 'drawing the diagrams')
  return got.mark
}

function paper(out) {
  const info = $.NSPrintInfo.alloc.init
  info.jobDisposition = $.NSPrintSaveJob
  info.dictionary.setObjectForKey($.NSURL.fileURLWithPath(out), $.NSPrintJobSavingURL)
  info.paperSize = $.NSMakeSize(612, 792)
  info.topMargin = info.bottomMargin = 62
  info.leftMargin = info.rightMargin = 68
  info.horizontallyCentered = info.verticallyCentered = false
  return info
}

function printPage({ view, window, frame }, out) {
  let run = null
  ObjC.registerSubclass({
    name: 'SywPrinted',
    methods: { 'printed:ok:context:': { types: ['void', ['id', 'bool', 'void *']], implementation: (_job, isPrinted) => { run = { isPrinted } } } },
  })
  const job = view.printOperationWithPrintInfo(paper(out))
  job.showsPrintPanel = job.showsProgressPanel = false
  job.view.frame = frame
  job.runOperationModalForWindowDelegateDidRunSelectorContextInfo(window, $.SywPrinted.alloc.init, 'printed:ok:context:', null)
  until(() => run, 'printing')
  if (!run.isPrinted) throw new Error('the page could not be printed')
}

function snapPage({ view }, out) {
  const settled = Date.now() + 1000
  until(() => Date.now() > settled, 'settling the page')
  let isWritten = false
  view.takeSnapshotWithConfigurationCompletionHandler($.WKSnapshotConfiguration.alloc.init, image => {
    const rep = $.NSBitmapImageRep.imageRepWithData(image.TIFFRepresentation)
    isWritten = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $()).writeToFileAtomically(out, true)
  })
  until(() => isWritten, 'taking the picture')
}

function run([kind, path, out]) {
  $.NSApplication.sharedApplication.setActivationPolicy($.NSApplicationActivationPolicyProhibited)
  const page = openPage(path)
  if (kind === 'png') return snapPage(page, out)
  const verdict = verdictOf(page.view)
  printPage(page, out)
  return `data-syw-document="${verdict}"`
}
