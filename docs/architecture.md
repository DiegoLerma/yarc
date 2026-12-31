# Architecture

Where code lives, what it may touch, and what checks that. Read this before adding a file to `src/main`.

YARC updates itself on its users' computers, so the question for every change is: **does it touch something that can read a page, a cookie, the disk or the network?** The layout answers that from the path alone.

## Processes: who is trusted

```mermaid
flowchart TB
  subgraph main [Main process: full access to the computer]
    core[core]
  end
  subgraph ui [YARC's own pages, yarc://ui, sandboxed]
    sidebar[sidebar, overlay, canvas,<br>Little Window bar, prompt, player controls]
  end
  subgraph web [Web pages and extensions, sandboxed, untrusted]
    page[one view per tab]
  end
  sidebar -- "window.arc (preload/ui.ts)<br>channels: IPC" --> uiipc[ipc.ts<br>sender must be yarc://ui]
  page -- "page preloads<br>channels: PAGE_IPC" --> pageipc[core/page-ipc.ts<br>every argument is hostile]
  uiipc --> core
  pageipc --> core
  core -. "state snapshots" .-> sidebar
  core -. "fixed scripts (core/page-scripts.ts)<br>and a Bend's own, sandboxed (core/page-bends.ts)" .-> page

  classDef trusted fill:#dcefec,stroke:#0a6c6a,color:#15202b
  classDef own fill:#e6e4f5,stroke:#4b3fa8,color:#15202b
  classDef hostile fill:#fbedd3,stroke:#8f5400,color:#15202b
  class core,uiipc,pageipc trusted
  class sidebar own
  class page hostile
```

| Folder | Runs in | May import |
|---|---|---|
| `src/main` | main process | `main`, `shared` |
| `src/preload` | inside a renderer, before its page | `preload`, `shared` |
| `src/renderer` | YARC's own pages | `renderer`, `shared` |
| `src/shared` | all three | `shared` only: no Electron, no Node |

The main process owns all state. Renderers get whole snapshots and send typed `Action`s back (`src/shared/actions.ts`). The two arrows into main are the attack surface, so each has one file: `src/main/ipc.ts` lists everything the UI can ask, and `PAGE_IPC` in `src/shared/ipc.ts` lists every channel a web page can send on.

## Layers inside the main process

```mermaid
flowchart TB
  index[index.ts<br>starts the app] --> browser
  browser[browser.ts<br>the controller: windows, layout, overlay, live pages] --> features
  ipc[ipc.ts<br>what the UI can ask] --> browser
  features[features/<br>commands, tabs, splits, spaces, canvas,<br>Little Window, Peek, media, menus, search]
  features --> net
  features --> update
  features --> sync
  features --> importers
  net[net/<br>ad blocking, extensions,<br>YARC's own requests] --> core
  update[update/<br>updater, signature check] --> core
  sync[sync/<br>history sync] --> core
  importers[importers/<br>Arc, Zen, Chromium] --> core
  browser --> core
  features --> core
  core[core/<br>windows, tabs, sessions, permissions, IPC guards,<br>page scripts, downloads, state and history files]

  classDef sensitive fill:#dcefec,stroke:#0a6c6a,color:#15202b
  classDef open fill:#f1f1f1,stroke:#666,color:#15202b
  class core,net,update,sync,importers,index,ipc sensitive
  class browser,features open
```

Teal is **sensitive**: the security gate rates a change there high risk, and `CODEOWNERS` asks for the owner. Grey is where most work happens.

| Tier | Holds | Rule |
|---|---|---|
| `core/` | Everything that creates a view or window, owns a session, answers a permission, registers IPC, runs a script in a page, starts another program, or reads and writes YARC's own files | Imports only `core/` and `shared/` |
| `net/` | What filters, makes or answers requests: ad blocking, extension APIs and their net rules, `outbound.ts` (every request a feature makes itself), `agent-server.ts` (the MCP server AI apps connect to) | |
| `update/` | Finding, checking and installing an update | |
| `sync/` | History sync: crypto, stores, cloud drives | |
| `importers/` | Reading other browsers' profiles | |
| `features/` and `browser.ts` | What the browser does with all that | **Uses no privilege itself** |

"Uses no privilege" is literal: a file in `features/` can't name `ipcMain`, `webPreferences`, `new BrowserWindow`, `executeJavaScript`, `fetch(`, `session.fromPartition`, `.cookies`, `webRequest`, `child_process`, `shell.openExternal`, `desktopCapturer` or `.debugger`. It calls a function in a sensitive tier that does one fixed thing: `uiView('canvas')`, `selectedText(wc)`, `searchSuggestions(engine, query)`.

So a feature that needs a new privilege has to add that function, and the pull request touches a teal folder. That is the signal.

## Where to change what

| To change | Go to |
|---|---|
| What happens on a command, shortcut or UI action | `dispatch` / `runCommand` in `features/commands.ts`, and whether one is offered in `features/can-run.ts`; action types in `src/shared/actions.ts` |
| Opening, closing, archiving, pinning, moving tabs | `features/tabs.ts` (`browser.tabs`) |
| Tabs YARC archived by itself: the sidebar's line, bringing them back | `features/put-away.ts` (`browser.tabs.putAway`) |
| What typed text is: an address, a file or a search | `features/typed-address.ts`, and the addresses in a pasted text `features/pasted-addresses.ts`, which also says what is never sent for suggestions; search engines and where their suggestions come from in `src/shared/url.ts` |
| The command bar's rows | `features/search.ts` (where they come from; loaded when the bar first opens), `features/bar-commands.ts` (the commands, settings and spaces it can offer now), `features/command-words.ts` (what people call them), `features/search-rank.ts` (their order), `core/history-search.ts` (pages in the history), `core/picks.ts` (what it learned from the rows you pick), `src/renderer/src/panels/CommandBar.tsx` |
| Where F6 goes, and Escape from the sidebar | `features/focus-areas.ts` (pages, the UI, a hidden sidebar), `src/renderer/src/focus-areas.ts` (sidebar and address inside the UI); arrow keys in the sidebar in `src/renderer/src/roving-group.tsx` |
| Split view | `features/splits.ts` (`browser.splits`), layout maths in `src/shared/split.ts` |
| Saving what a tab shows as a web page or a PDF | `features/save-page.ts` (the dialog, what is said; loaded on first use), `core/page-pdf.ts` (making the PDF), `keep` in `core/download-list.ts` (writing it, its row in Downloads) |
| Video and sound: the floating player, the cards in the sidebar, what a right click offers | `features/media.ts` (which tab floats or has a card), `features/floating-player.ts` (the window), `src/renderer/src/float.tsx` (its controls), `features/media-menu.ts`, `features/songs.ts` (what a page says it plays) with `net/song-artwork.ts` (its picture), `src/renderer/src/media-cards.tsx` |
| Reading a page's article without the rest | `features/reader.ts` (opening it, the space's light, what is remembered; loaded on first use), `core/reader-article.ts` (finds and copies the article), `core/reader-view.ts` (draws it in the page), `core/reader-style.ts` (its look), `core/reader-scripts.ts` (puts them together for `core/page-scripts.ts`), `src/shared/scene-colors.ts` (the scenes' colours where `tokens.css` doesn't reach) |
| Find in page | `features/page-search.ts` (one per window), the bar in `src/renderer/src/FindBar.tsx` |
| Spaces and folders | `features/spaces.ts` (`browser.spaces`) |
| What's New, spotlights, boards | `features/whats-new.ts` (`browser.whatsNew`) |
| Windows, which pages each shows, the overlay, live pages | `src/main/browser.ts` |
| A question before something that can't be taken back | `features/questions.ts` (the questions), `browser.ask`, `core/question-view.ts` (its own view over the window), `src/renderer/src/question.tsx` (the card) |
| Leaving a page with unsaved changes | `core/leave-page.ts`: holds the first request for the next page (`net/requests.ts` asks it) until `browser.askOver` has the answer |
| Quitting while files download | `before-quit` in `index.ts`, `browser.mayQuit` (also before an update's restart); which downloads run, and stopping them, in `core/download-list.ts`; the words in `features/download-questions.ts` |
| The list of downloads after a restart, and going on with a file | `core/saved-downloads.ts` (loads on first use): `Profiles/<id>/downloads.json`, at most 200 files, never from incognito. A file is `<name>.yarcdownload` until it is whole. Quitting, or Windows shutting down, renames that half, because Chromium deletes what a stopped download leaves under its name; at the next start, once there is internet, the site is asked for the file again, and only when its kind, its size and its ETag or date are the same does the download go on from the half |
| What a tab says when its page can't load, crashed or hangs | `src/shared/page-problems.ts` (which problem, its words and buttons), `core/tab.ts` (when; a hanging page's process is ended before its tab goes anywhere), `src/renderer/src/PageProblems.tsx` (the card, drawn by the window where the page would be, and loading again once the connection is back), `core/certificate-exceptions.ts` (Open Anyway on a bad certificate) |
| A name and password in an address (`https://name:secret@site`) | `withoutSignIn` in `src/shared/url.ts` (the address as it is shown and stored), `core/tab.ts` (keeps them until the page comes and answers the site) |
| Undoing a change to the sidebar | `src/shared/sidebar-undo.ts` (what a step is, taking it back), `features/sidebar-undo.ts` (`browser.sidebarUndo`: the steps), `UNDOABLE` in `features/commands.ts` (which actions) |
| A call the UI makes and waits for | `src/main/ipc.ts`, channel in `src/shared/ipc.ts`, exposed in `src/preload/ui.ts`, typed in `src/renderer/src/api.ts` |
| A message a web page sends | `PAGE_IPC` in `src/shared/ipc.ts`, handler through `core/page-ipc.ts`, sender in `src/preload/` |
| A script YARC runs in a page | `core/page-scripts.ts` (isolated worlds; also what YARC asks Chromium's PDF viewer: zoom, save), with the ones for video and sound in `core/media-scripts.ts`, which run in the reader's world to reach what plays in it; `core/page-devtools.ts` (DevTools protocol) |
| A tab opened in the background, or loaded again there by Forget: silent, its video and sound waiting for the first look | `stayQuietUntilSeen` and `seen` in `core/tab.ts`; `features/media.ts` knows which tabs are in sight |
| Bends: what a page gets, the library, the screens | `features/bends.ts` (with `bend-screens.ts`, `bend-files.ts`, `bend-boosts.ts`), format in `src/shared/bends.ts`; files in `core/bend-store.ts`; reaching a page in `core/page-bends.ts` and `src/preload/bends.ts` (`docs/bends.md`) |
| What AI apps can do over MCP | `features/agent.ts` with `agent-tools.ts`, `agent-organise.ts`, `agent-bends.ts`, `agent-approvals.ts`; rules in `src/shared/agent.ts`, `src/shared/agent-scope.ts`, `src/shared/agent-secrets.ts`, `src/shared/ai-chat.ts`; the server in `net/agent-server.ts`; local Claude Code and Codex runners, local-only chat store, and docked chat view in `core/ai-chat-*.ts` with `features/ai-chat*.ts` and `src/renderer/src/ai-chat*`; a page through `core/page-devtools.ts`, `core/page-frames.ts` (its frames) and `core/page-control.ts`; the bar in `core/agent-bar-view.ts` (`docs/agents.md`) |
| Who has a say in a page's requests, and in which order | `net/requests.ts`, the only listener for them: leaving the page (`core/leave-page.ts`), extensions' rules (`net/declarative-net-request.ts`), ad blocking (`net/adblock.ts`) |
| A request YARC makes itself | `net/outbound.ts`, a song's picture in `net/song-artwork.ts`; updates in `update/`, sync in `sync/` |
| A view or window of YARC's own | `uiView` / `uiWindow` in `core/ui-view.ts`; a tab's view in `core/tab.ts` |
| What an extension may do | `net/extension-access.ts` (what its manifest and the user allow, on which address), `net/match-patterns.ts`, `net/extension-guard.ts` (asked before every call and event of the library: a new API that needs a permission gets a line in `PERMISSION_FOR`; YARC's own extension APIs ask `extension-access.ts` themselves), `net/extension-permissions.ts` (`chrome.permissions` and its question, and what each permission is called in words), `net/extension-gestures.ts` |
| An extension's new version | `net/extension-updates.ts`: it is downloaded to `Profiles/<id>/Extension Updates/`, never next to the version you have, because every start loads the newest version it finds under `Extensions/`. When `missingFor` in `net/extension-access.ts` finds nothing to ask about it moves there and takes over; otherwise it waits, and `panels/extension-update.tsx` shows what it wants in the extension list and in Settings |
| Sessions, permissions, downloads, cookies | `core/profiles.ts`, `core/site-permissions.ts`, `core/permission-queue.ts`, `core/file-access.ts` (what a site may do with a file or folder it was given), `core/save-dialogs.ts` with `src/preload/save-dialog.ts` (which file was just chosen in a page's save dialog), `core/saved-files.ts` (marks what a site saved as coming from the internet), `core/download-list.ts`, `core/session-cookies.ts` |
| Clearing browsing data | `features/clear-data.ts` (what goes, what is said), `clearSiteData` in `core/profiles.ts` (cookies, site data, cache), `clearSince` in `core/history.ts`, the sheet in `panels/ClearData.tsx` |
| What is saved | `core/atomic-file.ts` (reading and writing a saved file: one that can't be read is never saved over), `core/store.ts` (`state.json`), `core/tab-histories.ts` (`tab-histories.json`: where Back and Forward lead in each tab, addresses and titles only), `core/favicon-cache.ts` (`Favicons/`, served on `yarc://favicon/` to UI views only), `core/history.ts` (SQLite; a damaged file is set aside as `.corrupt-<time>`), state types in `src/shared/types.ts` |
| Window layout, overlay | `core/window.ts`, `core/page-slide.ts` (the pages moving with the sidebar), `features/overlay-layout.ts`, `features/window-state.ts` |
| A feature | its file in `features/`, its panel in `src/renderer/src/panels/` |

Pure logic (layout maths, parsers, ranking) sits next to its feature without Electron imports, and has a unit test of the same name in `test/unit/`.

## What enforces it

| Check | Where | Catches |
|---|---|---|
| `test/unit/architecture.test.ts` (`pnpm test`, CI's required `check`) | this repo | Imports across processes; `core/` importing upward; a privilege used in `features/` or `browser.ts`; IPC registered outside `ipc.ts` and `core/`; a channel named as a string where it is used; a main file outside a tier; the gate's path list or `CODEOWNERS` missing a tier |
| `.github/security/semgrep.yml` (CI) | this repo | Bare `ipcMain`, weakened web preferences, code from strings, sandbox switches, cookie access |
| `security-gate.yml` | `main`'s copy only | Rates a pull request from its paths and added lines (`docs/security-review.md`) |

The test's failure message names the file, the rule and where the code belongs. Move the code; don't add an exception.

**`yarc://practice`**, the tour's practice tab, is the one YARC page that is a web page in a tab: each profile's session serves it (`servePractice` in `core/ui-origin.ts`), and only `practice.html` and the built `assets/` under that host, never `yarc://ui/`. It gets no `ui.js` preload and no `window.arc`. YARC talks to it through one fixed function, `tellPracticePage` in `core/page-scripts.ts`, which sends the tour's progress, whether the waves move and where the page sits in its window, and only while the tab still shows the practice page. History and the archive keep only http(s) pages, so it is in neither.

## Why this shape

- **Chromium** lets a layer depend only downward and has a security owner review every IPC definition, because the IPC contract is what hostile content can reach. Here: `core/` imports nothing above it, and both IPC surfaces are single files on the high-risk list.
- **VS Code**, also Electron, enforces its layers with an import lint. Here that is the architecture test, with no new dependency.
- **The limit:** the main process is one privilege domain. A folder can't stop code from doing anything; it makes privileged code easy to find and hard to add unnoticed. The real walls stay the process ones: sandboxed renderers, the `yarc://ui` origin check, isolated worlds.

## Adding things

- **A feature:** a file in `features/`, usually a class that gets the `Browser` (like `Tabs`), wired from `browser.ts`; its actions go in `features/commands.ts`. If the test says it uses a privilege, add one narrow function to the tier named in the message.
- **A UI call:** add the channel to `IPC`, the handler to `ipc.ts` (coerce every argument: `String(url)`, `Number(offset)`), the method to `preload/ui.ts`.
- **A setting:** its name, explanation and the other words people use for it go in `src/shared/settings-list.ts`, where the search in Settings finds them; the row takes its text from there (`<Row {...rowText('theme')}>`). A new section is a line in `SETTINGS_SECTIONS`, which also gives the command bar its "Settings: …" row.
- **A command:** its name and keys are a line in `BINDINGS` (`src/shared/keymap.ts`), with `palette: true` for the command bar. The other words people use for it go in `features/command-words.ts`: Enter runs it on its `names`, so leave out what people also search for, or put it in `onlyFinds`, which only shows it below the search. `test/unit/command-words.test.ts` lists both kinds.
- **A page message:** add the channel to `PAGE_IPC` and register with `onPage`/`handlePage`. Check `e.senderFrame` and the shape of every argument; a web page chose them.
- **A page script:** a function in `core/page-scripts.ts` with fixed code. Only numbers go into the code string, through `Number()`; the reader's words, colours and font go in as JSON, and all of them are YARC's own.

## The one script YARC didn't write

Page scripts are fixed so a reviewer can read every one. A Bend's script (`docs/bends.md`) is the single exception: the user wrote it, or turned it on after reading it, for a site they chose. It is kept apart from everything else:

- Only `core/page-bends.ts` hands it out, to the frame that asked and only for that frame's own address, and only `src/preload/bends.ts` runs it.
- It runs in an isolated world of its own per Bend (`webFrame.executeJavaScriptInIsolatedWorld`, world ids 3000 to 3999), never in the page's world: it shares the DOM and nothing else, with no `require`, no IPC, no `window.arc` and no extension API.
- It never runs on `yarc://`, extension, DevTools or extension-store pages, whatever the Bend's sites say.
- It arrives off on every computer; the switch is kept per computer, outside the Bend, for the script as it read when it was turned on.

`test/unit/architecture.test.ts` fails if any other file runs script in a page, and `test/e2e/bend-walls.spec.ts` checks each wall in the built app. The `yarc-script-run-in-a-page` lint rule says the same to a pull request.
