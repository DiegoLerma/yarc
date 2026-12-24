# Developing YARC

How to build YARC, how releases and updates work, and how the code is laid out. For using YARC, see the [README](../README.md).

## Building from source

You need **Node.js 22.22.2+, 24.15+ or 26+** (24 recommended; Stylelint needs these), Git and **pnpm** (`corepack enable` picks up the version pinned in `package.json`).

```bash
git clone https://github.com/yenebeb/yarc.git
cd yarc
pnpm install         # also downloads the Electron binary
pnpm dev             # start with hot reload
```

| Command | What it does |
| --- | --- |
| `pnpm dev` | Run the app in development mode, with a separate `YARC (dev)` profile |
| `pnpm build` | Production build into `out/` |
| `pnpm start` | Run the production build |
| `pnpm typecheck` | TypeScript check |
| `pnpm test` | Unit tests: URL handling, shortcuts, sidebar model, Arc parser |
| `pnpm test:e2e` | Build, then drive the real app with Playwright (tabs, spaces, splits, Little Window, persistence): one spec file per area in `test/e2e/`, every test with its own app and profile (`useApp()` in `test/e2e/app.ts`). How tests are written: [testing.md](testing.md) |
| `pnpm dist:win` | Windows installers in `release/` |
| `pnpm dist:mac` | macOS DMGs in `release/` (run on a Mac) |
| `pnpm dist:dir` | Unpacked app for quick local testing |

**Day cycle icons.** Edit [the shared drawing](../scripts/day-cycle/artwork.mts) and run `node scripts/day-cycle/export.mjs ../my-cycle` with a fresh directory.
You can edit a single SVG there and save it in `scripts/day-cycle/` (for example, `1415.svg`) to keep that edit across exports.
Run `pnpm exec electron scripts/render-icons.mjs --day-cycle ../my-cycle`. Then run `python3 scripts/day-cycle/shrink.py ../my-cycle/*.png ../my-cycle/mac/*.png` (a palette of 256 colors, a third of the size). Review the PNGs and copy the changed ones to `src/renderer/public/day-cycle/`. For the macOS Dock, copy the matching PNGs from `../my-cycle/mac/` to `build/mac/day-cycle/`.

## Releasing

Releases are automatic, once a day: at 04:17 UTC, `main` is released if anything merged since the last release changes the app, so users get at most one update a day. Label a PR `release:now` to release it as soon as it merges (an urgent fix); Electron bumps are released at once too (below).

1. The [release workflow](../.github/workflows/release.yml) tags `main`'s newest commit with the next version: the biggest bump the unreleased PRs ask for, a patch by default (`v0.1.2` → `v0.1.3`), or a minor or major with the PR label `release:minor` or `release:major`. A PR labeled `release:skip` (or with `[skip release]` in its commit message), or one that only changes workflows, docs, tests or top-level Markdown, doesn't count towards a release and ships with the next one.
2. It builds Windows, macOS and Linux from that tag and uploads them to the release, with a `release.json` that names the Electron version, so installed copies can tell a security update from a normal one. The release notes start with a Download table that links each installer, since GitHub lists the update files alongside them; files nothing downloads (`latest-mac.yml`, the DMG and zip blockmaps) aren't uploaded. The README's download buttons go to `docs/site/download/` on the Pages site, which asks GitHub's API for the newest release and starts the download of the matching file, since every file's name has its version.
3. Once all three builds succeed, the release is published. If one fails, the release stays a draft.

So a release can't break unnoticed after a merge, every pull request runs the same workflow as a dry run: the three builds, tests and packaging, without a tag, a draft, the signing secrets or an upload. CI's required `check` job also lints every workflow file with [actionlint](https://github.com/rhysd/actionlint), because GitHub only reads a workflow file when it runs.

Each PR's `## What's New` section is also the app's **What's New**: before the builds, [`scripts/changelog.mjs`](../scripts/changelog.mjs) collects those lines from the PRs merged for each release tag into `build/changelog.json`, which the build bakes into the app, so it shows offline. Dependabot PRs, PRs labeled `release:skip` and `none` lines are left out. Local builds have an empty changelog; run `node scripts/changelog.mjs` (needs `gh`) to build one.

The version lives in git tags; `package.json` says `0.0.0-dev` and CI stamps the tag's version into it at build time. To release by hand, run the workflow from the Actions tab: `auto` takes the bump from the unreleased PRs (and releases nothing if none counts), or pick one.

Installed copies only see published releases: Windows downloads the update via `latest.yml` and checks the installer's `.sig`, macOS downloads the `-mac.zip` and checks its `.sig`, and Linux gets a notice that links to the new `.AppImage`; apt installs follow the apt repository below.

The macOS zips and the Windows installers are signed with an Ed25519 key, and the app only installs an update signed with the key whose public half is `UPDATE_PUBLIC_KEY` in [`src/main/update/update-signature.ts`](../src/main/update/update-signature.ts). The private key is the `MAC_UPDATE_SIGNING_KEY` repository secret (named before Windows used it too); without it (or with a key that doesn't match) the macOS and Windows builds fail. To make a new key pair, run `node --experimental-strip-types scripts/sign-update.mts keygen <file>`, put the printed public key in `UPDATE_PUBLIC_KEY`, and the file's contents in the secret. Installed copies only accept updates signed with the key they were built with, so a new key only reaches them through one manual reinstall.

### Arch Linux package

`packaging/aur/PKGBUILD` is the recipe for the Arch package `yarc-bin`: it unpacks the release's AppImage into `/opt/yarc` and adds the `yarc` command, a launcher entry, the icon and `yarc-update`. The release fills in its version and the AppImage's SHA-256 and uploads it as `PKGBUILD`, so `releases/latest/download/PKGBUILD` is always the newest one; `yarc-update` downloads that and runs `makepkg -si`. The copy in the repository keeps the version it was last tried with.

It isn't on the [AUR](https://aur.archlinux.org) yet (it takes no new accounts for now). To publish there: copy a release's `PKGBUILD` into a clone of `ssh://aur@aur.archlinux.org/yarc-bin.git`, run `makepkg --printsrcinfo > .SRCINFO` on Arch, commit both and push to its `master`.

### The apt repository

The release's own files are the apt repository, so there is nothing to host: `yarc.sources` points apt at `releases/latest/download/`, where it finds `InRelease` (the signed index) and `Packages`. GitHub answers those with redirects to the newest release, which apt follows; a release is published in one step, so the two always belong together. `Packages` names the `.deb` by its version (`download/v<version>/…`), so an index fetched before a newer release still finds its file. Only the newest version is offered.

The build job writes `Packages` from the `.deb`; the sign job signs it with `scripts/apt-release.sh` and writes `yarc.sources` with the public key inside it (apt 2.4+: Ubuntu 22.04, Debian 12). The key is the `APT_SIGNING_KEY` secret of the `release-signing` environment; without it the release fails, because apt looks for `InRelease` in the latest release and one without it would cut off everyone who added the repository. To make it:

```sh
export GNUPGHOME=$(mktemp -d)
gpg --batch --passphrase '' --quick-generate-key 'YARC apt repository' ed25519 sign never
gpg --export-secret-keys --armor   # the secret's value; keep a copy somewhere safe
```

Never replace the key: everyone who added the repository would have to download `yarc.sources` again before apt accepts another update.

### Electron security updates

Chromium and V8 security fixes reach YARC only through a newer Electron, so they ship without waiting for anyone:

1. [Dependabot](../.github/dependabot.yml) checks npm daily and opens a PR once a new Electron version has been out for a day.
2. If that PR is a **patch** or **minor** bump, [dependabot-automerge](../.github/workflows/dependabot-automerge.yml) labels it `release:now`, merges it once CI passes and starts the release workflow. Other Dependabot patch and minor bumps merge the same way but get the `release:skip` label and no release of their own: they ship with the next real change, so users aren't asked to update for a dev dependency. Majors wait for a person. Every package, Electron included, is only proposed once a version has been out for a day (Dependabot's cooldown), so a hijacked release is usually pulled before it reaches YARC.
3. Installed copies find the release within the hour. Windows and macOS download it and show *Restart to Update* in the sidebar; because the release's Electron differs from the running one, they ask with the relaunch card if there's no restart within a day. Linux shows *Update Available* with the download.

Details and gaps are in [docs/electron-notes.md](electron-notes.md#6-security-updates-from-an-electron-release-to-users).

## How it works

```
┌───────────────────────── BrowserWindow ─────────────────────────┐
│ UI renderer (React): sidebar, window frame, split handles        │  ← bottom layer
│        ┌──────────────────── WebContentsView ───────────────────┐│
│        │ the web page (one view per open tab, per profile)       ││  ← middle
│        └────────────────────────────────────────────────────────┘│
│ Overlay view (transparent): command bar, find, panels, peek      │  ← top, only when open
└──────────────────────────────────────────────────────────────────┘
```

- The **main process** owns all state (`src/main/browser.ts`). The UI renderers get a full snapshot whenever something changes, and send back typed actions (`src/shared/actions.ts`).
- **Several windows** share that state; each has its own space, selected tabs, splits and sidebar visibility (`src/main/features/window-state.ts`, see `docs/multi-window.md`). A page lives in one window at a time.
- Every **profile** is an Electron session partition (`persist:profile-<id>`). Each one has its own extension host (`electron-chrome-extensions`, `electron-chrome-web-store`) and its own SQLite history (`node:sqlite`, so there are no native modules).
- Every **sidebar item** can have a live `WebContentsView`. Pages load once they are selected (a link opened in the background loads at once) and unload when closed, archived or an hour out of sight, which keeps memory down. A page with text typed in it (`core/typed-text.ts` asks the page whether, never what) and a pinned tab or favorite that may notify stay loaded until memory is short; one closed with text in it waits frozen for Undo (`features/closed-pages.ts`).
- **Shortcuts** are caught in `before-input-event` on every web contents, so they work whichever page has focus. A shortcut goes by the letter or symbol the key types, as in other browsers; digits, and keys that type no Latin letter (Cyrillic, Greek, Option on a Mac), go by their place on a US keyboard (`keyName` in `src/shared/keymap.ts`). A view that leaves the window takes the keyboard along, so `returnKeyboard` (`src/main/browser.ts`) then gives it to what is shown.
- **With a panel in front**, Close Tab closes the panel, commands that change the tab it covers do nothing, and Find and Escape reach the panel's own page: Escape closes an open dropdown or popover there first, then the panel.
- **Print, Save Page As and View Page Source** are the exception: pages use those keys themselves, so a menu holds them (`PAGE_FIRST` in `src/shared/keymap.ts`) and acts only on what the page leaves.

Where each of these lives, which folders are security-sensitive and what checks that: [architecture.md](architecture.md).

## Measuring speed

YARC measures nothing by itself. Started with `YARC_PERF=<file>`, it times its own startup and the work that runs often (sending the state to the sidebar, laying out the views, a command-bar search, saving `state.json`, and every time the main process was busy for over 50 ms), and writes the numbers to that file when it quits ([`src/main/core/perf.ts`](../src/main/core/perf.ts)). The file stays on this computer; without the variable none of it runs. With it, the log (`main.log`) also gets a line for every load still going after 30 seconds (the site's origin, and whether the page itself or something on it hasn't arrived; never for incognito) and, ten seconds after launch, one per extension saying whether its background runs.

```sh
pnpm build
node scripts/perf.mjs          # --tabs=100 --archive=1000 --history=20000 --favicon=700 --launches=3 --json
```

[`scripts/perf.mjs`](../scripts/perf.mjs) fills a throwaway profile, starts the built app on it and prints what startup, loading 20 tabs, switching tabs and spaces, searching as letters are typed (main's side of it), resizing, saving, loading a 100-asset page and switching tabs with Library open cost, with each process's CPU time and memory (including after a pressure-sleep pass). The defaults are the size of a profile in daily use. It answers only from its own local server. Run it before and after a change that should make something faster, on the same machine with little else running: the numbers compare runs, they aren't absolute (Playwright starts the app with a debugger attached).

A new thing to time is one line where the work happens: `timed('name', () => work())`, `stopwatch('name')` around a longer stretch, or `perf?.mark('name')` for a step of startup.

`node scripts/check-bundle-budget.mjs` checks the built sidebar, overlay, renderer assets, preload and main bundle sizes after `pnpm build` and runs in CI (`check`). Ceilings leave about 15% headroom; when an intentional change crosses one, raise the limit in `BUDGETS` in the same PR and note why in the PR description.

## Contributing

Before opening a PR, run `pnpm typecheck && pnpm test && pnpm test:e2e`. `main` only accepts pull requests whose CI passes (`check`, and `e2e` on Ubuntu, Windows and macOS), and every PR needs a `## What's New` section. [arc-reference.md](arc-reference.md) collects what we know about Arc's behavior; corrections are welcome.

## README pictures

The clips and screenshots in `docs/screenshots` are filmed in the real app, on demo pages in [`scripts/readme-media/site`](../scripts/readme-media/site) served under invented `.test` domains, in a profile that is thrown away. With ffmpeg, Python 3, Pillow and NumPy installed (`pip3 install pillow numpy`):

```bash
pnpm build
node scripts/readme-media/record.mjs          # or name some: start-page spaces split-view peek command-bar canvases floating-player
```

Every clip is a short scene in `scenes.mjs` that reads like a script: `film.press('.space-dot[title="Work"]')`, `film.wait(1.3)`. The camera (`film.mjs`, with `film-camera.mjs` in the app's main process, `film-page.mjs` in every page and `film-table.mjs` where the frames are put together) stops the app's clock and draws it one frame at a time, so a clip is smooth however slow the computer is, and nothing on your screen gets in it. All pictures have the address in the sidebar and no bar across the top.

What a scene can ask of `film`:

- `press`, `moveTo` and `grab` take a selector (and the `text` it must hold) or a point in the window. `moveTo` carries what was grabbed, `drop` lets it go.
- `act(change)` asks something of the app between two frames; what then moves starts in the next one. `cut(change)` does it off camera, with ten seconds passing unseen. After every step the camera waits until no page loads or changes any more; `openSlowly` films the waiting too.
- `wait(seconds, during)` films, and calls `during` before every frame with the share of the time that has passed. `mix(share, change)` leaves that much of the picture from before the change over the next frame.
- `still(name)` writes the window as it is now.

These move with film time: CSS transitions and animations, `element.animate()`, drawings that move inside an `<img>`, the caret, `Date`, `setInterval`, timers of 0.4 s and longer, and a web page's `requestAnimationFrame`. A demo page can also define `window.filmTime(seconds)`. These go on by themselves, so look twice at them: shorter timers (filmed once they are done), `<video>`, animated GIFs, SVG's `<animate>`, smooth scrolling, and what the main process moves or times itself.

A clip is an animated WebP, because GitHub plays no video in a README; keep it under 2 MB (the start page: 4.5 MB), and all that the README loads at once under 10 MB. `develop.mjs` makes the files a page shows from what was filmed, `webp.py` writes the animated ones, and `frame.py` puts the README's frame round every picture: a strip of the banner's evening sky with a brass line. Beside every clip is a `<name>-still.webp`, a moment of the clip that its scene picks with `film.still()`: people who asked their system for less motion see it instead.

In the README every picture takes the full width, under the words about it. Don't float one beside them: GitHub breaks words anywhere, so on a tablet or in a narrow window the text next to a picture falls apart into a column of single letters.

The pictures of yarc.app are made the same way, without the frame: `record.mjs --site=<folder>` writes them there and leaves `docs/screenshots` alone, the README's clips as MP4, WebM and a poster, stills as WebP, and the ones only the site has (`siteScenes`: `little-window`, `site-demo`, `sidebar`, `agents-working`, `bend-editor`, `tour-player`).

Look at every picture before you commit it. So far they have only been filmed on Windows: on a Mac the camera draws the traffic lights itself, and neither that nor the rest has been tried there.

The picture a shared link shows to the repository (`docs/screenshots/social-preview.png`) is the banner's evening, words and ship beside the window in `split-view-still.webp`, drawn on any platform with `pnpm exec electron scripts/social-preview.mjs`. GitHub has no API for a repository's social preview, so upload the file by hand under **Settings › General › Social preview** after it changes.

The download buttons (`docs/site/download/`, also on the website) and the README's drawings (`docs/screenshots/readme/`) are SVGs in the banner's colours: still, letters as outlines, at most about 25 KB each. The two strips and the sunrise have no size of their own, so a phone shows their middle at full height: 324 of the 838 px on a phone 390 px wide, 294 on one of 360. Keep what matters between x 274 and 564. A promise's `-phone` picture has more of nothing below it, so its words keep to their own column there.
