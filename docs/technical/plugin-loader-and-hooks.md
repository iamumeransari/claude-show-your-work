# Engine rules

Things the Claude Code hooks loader and runtime enforce. Breaking one of the loader rules means the whole module fails to load, usually with no visible error (only in `claude --debug-file`). `claude plugin validate` does not catch them; `claude plugin test .` does, because every test loads the module.

## The loader

- **A function that takes `$` must have a name used nowhere else in the file.** Not even a local variable in another function. `function probe($, ...)` plus `const probe = await ...` elsewhere broke 0.5.1 (issue #3). Pick distinct local names (`facts`, `where`, `shown`, `loaded`).
- **`$.env.get` takes a literal string.** `$.env.get(name)` with a variable is rejected so the engine can list what a module reads. Write one call per variable.
- **`$.plugin.root` is spelled exactly like that.** `$.plugin?.root` or destructuring is rejected.
- `$` is always used as `$.noun.event(...)` at the call site; `on` is always `on("<event>", hook)`.
- **`hooks.json` loads `bundle.tsx`, which `tools/bundle.mjs` joins from the modules.** Claude Code 2.1.299 and later let an entry module pass `$` into a function imported from a sibling module; 2.1.292 to 2.1.296 refuse it (`$ is passed to "setUp", imported from "./setup"`), and the plugin then doesn't load at all, with no message. In one file nothing crosses an import, so every version loads it. Edit the modules, then run `node tools/bundle.mjs`; CI fails if `bundle.tsx` is out of date, runs the bundle step's own tests (`node --test tools/bundle.test.mjs`), and validates and tests on 2.1.326. The step stops, naming the file and line, on an import it can't join (one that spans lines, `as`, `* as`, a bare import or a re-export) and on a top-level name two modules both declare. `hooks.json` takes one module per plugin, so a second module can't be added to warn older versions. The rules above apply in every module. An imported `let` is read-only to the importer, so state assigned from more than one module lives in one shared object. A top-level `const` that two modules declare must be identical, or the bundle step stops.
- **The oldest Claude Code that loads the plugin is 2.1.326.** Before it, `tool.run` isn't an event, so the module is refused and nothing runs (before 2.1.286, `prompt.compose` and `atom` are missing too). Claude Code has no manifest field for a minimum version, so the README's Install section states it.
- **In a `.tsx` file, `h` and `Fragment` are reserved.** Claude Code compiles every element to a call of `h` and a fragment to `Fragment`, so a variable, parameter or function of either name would capture every element. The directory review refuses it, and the bundle step stops on it (object keys like `{ h: 1 }` are fine).
- **Past an import, `$` is followed only into a function declaration.** In any module but the entry one, a function that takes `$` is written `function name($, ...) { ... }`, never `const name = ($, ...) =>`, or the module doesn't load.
- **An atom is read only where it is declared.** `read($, x)` and `update($, x, ...)` need `x` made by `atom(...)` in a const of the same file, so each file that reads or updates `welcome` declares it.
- **A hook's filter is read from the entry module's own consts.** With `WELCOME` imported, `claude plugin validate` lists `on('ui.render', { requestId: WELCOME }, ...)` as `requestId=?`, so `register.tsx` spells the id itself.

## Runtime behaviour

- **A plugin's own `$.command.run` never reaches its own `command.run` hook.** To start the tour from code, call `startTour($)` directly, then run the command only to get a row in the chat. The `CommandOutput` render hook recognises the row by its args.
- **Command rows start with the plugin's name.** A `CommandOutput` row's `text` reads `show-your-work: <what the command returned>`, so its first line starts with `show-your-work:`, the same as the marker. Read markers from the **last** line (`markOf` uses `findLast`).
- `CommandOutput` props: `command` (no slash, e.g. `img`), `args`, `text`, `isErrored`, `onScreen` (`null` when scrolled out of view).
- **Hot reload (`/reload-plugins`) may not re-run `session.start`.** Anything a hook needs (temp folder, ffmpeg path, cell size, version gate) comes from `setUp($)`, which is memoised and called lazily from the tool call, `/img` and `/show-your-work`. Module state resets on reload.
- **Pane hooks size from `e.props.bodyColumns` and `e.props.bodyRows` (or `e.props.scroll.bodyRows`).** `e.viewport` is the whole screen. See `paneSize`.
- **`Button` can hold `Text` children only on Claude Code 2.1.295+.** Older versions refuse the render. `canColourButtons` is set from `$.session.version()` in `setUp`.
- `$.process.run` takes `{ timeoutMs }`. A login shell (`sh -lc`) can hang on a slow profile: it gets 5 s, then a plain `sh -c`.
- **`$.process.run` times out after 30 s by default** (at most 600 s), and then kills the process and everything under it. It also waits for the child's stdout and stderr to close, so a background child that keeps them open holds the run until the timeout. On a desktop `xdg-open` doesn't know (niri, sway…), `xdg-open` runs the app in the foreground until it quits, so a viewer opened that way closed after 30 s. `openArgv` (`player.tsx`) starts it with `setsid -f` and its stdio on `/dev/null`, so the run returns at once.
- **Work started from a `ui.render` is cancelled when a newer render replaces it** (`$.process.run(...) aborted`, `ui.render: superseded`), even work left running in the background with `void`. A playing video or a window being resized re-renders many times a second, so anything slow started inside a render (a re-cut, a measure, `sips`) may never finish. Start it after a short `$.clock.sleep`, never let a cancellation overwrite known state, and forget a cancelled attempt so a later render asks again (`sharpen`, `measureCells`). Work started from a timer or a button press isn't tied to a render.
- An `Image` source that equals the last one drawn is not sent again. That's why sources carry a `generation` (see `showing-images.md`).
- A process that must outlive the session (the channel move) is started through `DETACH` (`updater.ts`), which forks it into a session of its own with perl's POSIX module.
- **On Team and Enterprise logins, Claude Code's `cc-plugin-sec-default` guard runs ahead of every mod and skips their `prompt.compose` hooks** (each session prints "its prompt.compose hook was skipped"). Anything Claude must read goes as `prompt.submit` context instead, which the guard leaves alone (#13).

- **The same guard can refuse a program run on the call's own file** (`this repeats a Bash call that is not allowed; serve an allowed call at tool.run`, #42). `tool.call` runs ahead of the permission check, so the plugin's tools ask nothing there. When the guard refuses, `serveShow` returns null, the hook passes the call on with `next(e)`, and `tool.run` serves it once it's allowed. Never get around the refusal by running on a copy of the file. The guard is seated only on Team and Enterprise logins or with managed settings: `claude --debug-file` says `cc-plugin-sec-default@builtin not seated` everywhere else, so there the refusal can only be simulated (`tests/permission.test.ts`).
- **`tool.run` hears exact names only**, one or a list; a pattern never matches.

## Interactive pages: tried and dropped (2026-11)

A live page inside a transcript row was prototyped (a hidden browser over CDP, its frames swapped into an `Image`) and dropped: in the terminal it can't match using the real app, which Open page already opens. What it established about the engine:

- A `Client` can't draw pictures (`ClientElements` has no `Image` or `Raster`), but an empty `Client` in a `position: "absolute"` Box laid exactly over an `Image` leaves the picture drawn and receives every pointer event over it, in cells (and `fine` sub-cell positions where the terminal reports pixels).
- After a `down` in a `Client`'s region it holds the pointer until the `up`: the transcript neither selects text nor scrolls meanwhile.
- `surface.post` delivers at most one post per frame (a later one replaces an undelivered one), so a press and release in one frame arrive as the release alone. Queue events in the instance's state until the hooks module acknowledges them through `{ props }`.
- Keys reach a `Client` only after a click gives it the focus; Escape returns it. A burst typed at once can arrive as one multi-character `key`.
- The mouse wheel can't be caught over a transcript row: `ui.scroll` only fires for a `Pane` body or the `AbovePrompt` band.
- A hook that passes `$` to a helper needs that helper declared at the top of its file, or the loader refuses the module.
- Headless Chrome: `Page.setWebLifecycleState` frozen never draws again after `active`, and headless tabs are always visible. Playwright's Chrome for Testing 1234 hung on `--screenshot` on macOS; its headless shell renders in ~0.3–1.5 s.
