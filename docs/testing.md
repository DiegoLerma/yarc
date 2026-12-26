# Testing

How YARC is tested, and the rules every test follows. A pull request that adds or changes a test is reviewed against this page.

## Two kinds of tests

| | Unit tests | End-to-end (e2e) tests |
| --- | --- | --- |
| Where | `test/unit/*.test.ts` | `test/e2e/*.spec.ts` |
| Runs | plain functions in Node (`node --test`) | the built app, driven by Playwright |
| Speed | the whole suite in seconds | about a second per test |
| Command | `pnpm test` | `pnpm test:e2e` (builds first) |

**Pick the cheapest test that can catch the bug.** Anything that can be checked without Electron is a unit test: parsing, importers, the sidebar model, layout maths, sync, shortcuts, settings. An e2e test is for what only the real app shows: views and windows, focus and keys, pages loading, menus, extensions, IPC. One e2e test per thing a user does; its edge cases go in unit tests.

## Rules for every test

1. **Its name says what a user can do or see, in plain words.** Anyone should understand it without knowing the code: `closing a tab puts it in the archive, and it can be reopened`, not `close() calls archive.push`. No file, function or setting names.

2. **It stands alone.** It passes when it runs by itself, in any order, and after any other test failed. It makes everything it needs itself: its tabs, spaces, Bends, settings and files. It never uses something an earlier test left behind.

3. **One test is one user flow, read top to bottom.** A flow is what a user does for one thing, with a check after each step: pin a tab, see it pinned, unpin it, see it gone. A different flow, or the same one from another starting point, is another test. Every e2e test starts its own app (about a second on CI), so a test that would only repeat another one's setup to check one more step belongs in that test. A helper is named for what the user does (`openTab('/one')`), not how it is done.

4. **It never waits for a fixed time.** No `setTimeout`, `waitForTimeout` or sleeps. Wait for the result a user would notice:
   - on a page: `await expect(locator).toBeVisible()`, `toHaveText(...)`, `toHaveCount(...)`;
   - anywhere else: `await expect.poll(() => something()).toBe(value)`.

   The waits retry until they pass or time out, so they are as fast as the app and as patient as a slow CI machine. Wait for the end of a slide or a fade (`toEqual(finalPlace)`), not for a moment on the way (`toBeLessThan(20)`) with a plain `expect` after it.

5. **To check that something did *not* happen, first wait for the moment it would have happened.** A check for "nothing" passes at once, before the app has had a chance to do the wrong thing. So wait for the end of the step that would have caused it (the call returned, the page finished loading, a later request arrived), and only then check.

6. **After anything that happens later, wait.** `dispatch(...)` returns once main has handled the action, so what the action itself changes can be read straight away. What follows from it (a page loading, a file written, a menu opening, a message to the overlay) needs a wait from rule 4.

7. **No cleanup code.** Every test gets a new app with a new profile and closes it afterwards (`useApp()` in `test/e2e/app.ts`). No `try`/`finally` that puts settings, windows or stubs back.

8. **Fake only what a test can't drive for real**: the operating system's dialogs, native menus, opening a file in another app, a drag out of the window, the real pointer's position, another computer. Use the helpers in `app.ts` (`answerSaveDialogWith`, `captureNextMenu`, `downloadsGoToNewFolder`, `launchAnotherComputer`). Never replace YARC's own code to make a test pass.

9. **A test for one platform says so at the top**: `test.skip(process.platform !== 'darwin', 'macOS only: the traffic lights')`. Never `if (...) return` inside a test: that reports a pass for a test that did not run.

10. **Find things the way a user does**: by role and name (`getByRole('button', { name: 'Save' })`), by label, by visible text; a CSS class only when nothing else names it. Check pages with Playwright's own assertions (`await expect(locator).toHaveText(...)`), not `expect(await locator.textContent())`, so they wait.

11. **Keys go through the real input path.** Playwright's keys skip Electron's `before-input-event`, where YARC's shortcuts live, so send keys with `wc.sendInputEvent` (`pressInActiveTab`).

12. **Tests don't touch the internet.** The app only reaches the test's own web server (`base`, and `otherSite()` for a second site); every other host fails to resolve. A page or file a test needs is served by `startServer` in `app.ts`.

13. **A test that fails now and then is a bug**, in the test or in the app. Find the race and fix it. CI never runs a test again to make it pass (`retries: 0`), and a timeout is never raised to hide a slow wait.

14. **Comments only say *why*, from outside the code**: an Electron or Chromium behaviour, an ordering reason. A step that needs explaining needs a better name.

## Unit tests

- Use `node:test` and `node:assert/strict`.
- Test what a module promises through what it exports, not its private details.
- Fast and the same every run: no network, no real timers (`t.mock.timers`), no reading the clock where a time can be passed in, and files only in a new temporary folder per test.
- Each test makes its own data. A shared fixture is a function that returns a new object every time, never one object that tests change.
- A test that can't run on one platform says so with `{ skip: 'why' }` on the test or suite, never `process.exit(0)`.
- They run under `node --experimental-strip-types`: no parameter properties, enums or namespaces in anything they import.

## E2E tests: how they work

- `useApp()` at the top of a spec file starts one local web server for the file and a new app, on a new profile, for every test. The profile has a tiny ad-block list, so the app never downloads the real ones.
- The app runs with `YARC_TEST=1`, which puts the `Browser` on `globalThis.arcBrowser`. Tests read it with `state()` and `space()`, and act with `dispatch(action)`, the same actions the UI sends. Because they reach `Browser` untyped, grep `test/` after renaming one of its members.
- The sidebar is `await sidebar()`, the overlay (command bar, panels, sheets) is `await overlay()`, a page is `await pageWithUrl('/one')`.
- `useApp({ NAME: 'value' })` starts every app of the file with those environment variables. `restart()` quits and starts the app again on the same profile; `launchAnotherComputer()` starts a second app with a profile of its own, for sync tests. Everything is closed after the test.
- On Linux, tests run in up to 4 workers at once, each drawing on a virtual screen of its own (`test/e2e/screen.ts`, which needs Xvfb), so no app can take another's focus or pointer; the screen's own pointer lies in its far corner, away from the windows. On macOS and Windows every app shares the one desktop, so tests run one at a time, and CI splits them over several machines instead (`.github/workflows/e2e.yml`). Each OS still reports one check, `e2e (<os>)`, which passes only when all its parts did.
- On macOS, CI runs only part of the tests for a pull request: the files listed under `e2e-macos` in `.github/workflows/ci.yml`, about what a Mac does its own way and about safety. All of them take almost an hour there, and GitHub's free plan runs only 5 macOS jobs at once. `e2e-macos-daily.yml` runs all of them every night before the release; a failure there doesn't stop the release. A new spec file about something a Mac does differently goes on the list. To run all of them for a branch: `gh workflow run e2e-macos-daily.yml --ref <branch>`.
- Before any test, Playwright's global setup (`test/e2e/warm-up.ts`) launches the app once and closes it: on a fresh CI machine the first launches read Electron from disk, and four at once could take longer than a test waits for its window.
- When a test fails, its report has the app's own output attached.

## Running

```bash
pnpm test
```

```bash
pnpm test:e2e
```

One file, or the tests whose name matches some words, after `pnpm build`:

```bash
pnpm exec playwright test test/e2e/tabs.spec.ts
```

```bash
pnpm exec playwright test -g "archive"
```

Before you push a new or changed e2e test, run it several times in a row. A test that passes five times out of five on your machine can still fail on CI, but one that fails here certainly will:

```bash
pnpm exec playwright test test/e2e/tabs.spec.ts --repeat-each=5
```

Two ways to make the suite faster were measured on CI in December 2026 and left out. Looking every 20–100 ms in `expect.poll` saved nothing there. Starting the next test's app during the test before it saved 20% of the test time on Windows, but two of six Windows jobs then failed in ways they hadn't before. About half of the time goes to starting and closing the app; on Linux the workers already use the whole machine.

On Linux the tests start their own virtual screens, so they need the `xvfb` package but no screen of their own.
