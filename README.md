<p align="center"><a href="https://yarc.app"><img src="docs/screenshots/banner.svg" width="100%" alt="The open-source Arc alternative. Your browser, your data, free to change ships: in an evening harbour full of browser boats, Arc's old captain steps aboard YARC's pirate ship and brings his tabs"></a></p>

<h1 align="center">YARC: an open-source Arc browser alternative</h1>

<p align="center"><b>For people who loved Arc: a free, Chromium-based browser that goes further.</b><br>
Vertical tabs, Spaces, the command bar and split view, plus canvases, ad blocking and sync.<br>
Arc shut down on 22 December 2026. YARC brings your Arc tabs along and runs your Chrome extensions.</p>

<p align="center">
<a href="https://yenebeb.github.io/yarc/download/?for=mac"><img src="docs/site/download/mac.svg" width="240" alt="Download for macOS, Apple silicon"></a>
<a href="https://yenebeb.github.io/yarc/download/?for=windows"><img src="docs/site/download/windows.svg" width="240" alt="Download for Windows"></a>
<a href="https://yenebeb.github.io/yarc/download/?for=linux"><img src="docs/site/download/linux.svg" width="240" alt="Download for Linux"></a><br>
<sub>Also for <a href="https://yenebeb.github.io/yarc/download/?for=mac-intel">Intel Macs</a>, <a href="https://yenebeb.github.io/yarc/download/?for=windows-arm">Windows on Arm</a> and <a href="https://yenebeb.github.io/yarc/download/?for=deb">Debian and Ubuntu (.deb)</a> · <a href="https://github.com/yenebeb/yarc/releases/latest">All files</a></sub><br><br>
<a href="https://yarc.app">Website</a> · <a href="#moving-from-arc">Moving&nbsp;from&nbsp;Arc</a> · <a href="#features">Features</a> · <a href="#how-yarc-is-built">How&nbsp;it's&nbsp;built</a> · <a href="#contributing">Contributing</a>
</p>

<p><a href="docs/screenshots/start-page.webp"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/screenshots/start-page-still.webp"><img width="100%" src="docs/screenshots/start-page.webp" alt="YARC's start page: behind the search field a day passes over a harbour, from morning to sunset to a night with lit windows and a lighthouse, beside the sidebar with favorites, a folder, a pinned tab, a canvas and Today tabs"></picture></a></p>

<p><picture><source media="(max-width: 500px)" srcset="docs/screenshots/readme/nothing-phone.svg"><img src="docs/screenshots/readme/nothing.svg" width="56" align="left" alt=""></picture><b>Nothing collected</b><br>
No telemetry, no account, no YARC servers. Nothing is counted or reported, not even crashes.<br clear="all"></p>

<p><picture><source media="(max-width: 500px)" srcset="docs/screenshots/readme/sync-phone.svg"><img src="docs/screenshots/readme/sync.svg" width="56" align="left" alt=""></picture><b>Sync on your terms</b><br>
End-to-end encrypted, through your cloud drive, your own server or your own network.<br clear="all"></p>

<p><picture><source media="(max-width: 500px)" srcset="docs/screenshots/readme/free-phone.svg"><img src="docs/screenshots/readme/free.svg" width="56" align="left" alt=""></picture><b>Free to go</b><br>
Open source under GPL-3.0. <i>Export Everything</i> hands it all back in one folder.<br clear="all"></p>

<p align="center"><sub>YARC only goes online by itself to check for updates and to refresh its ad-blocking lists.<br>
An independent project, not affiliated with The Browser Company.</sub></p>

## Features

### Spaces

Each space has its own color or landscape, and its own profile with separate logins, history and extensions. Swipe on the sidebar, click an icon at the bottom or press <code>Ctrl+1–9</code> (<code>Alt+1–9</code> on Windows) to switch. Drag the icons to put your spaces in order.

<p><a href="docs/screenshots/spaces.webp"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/screenshots/spaces-still.webp"><img width="100%" src="docs/screenshots/spaces.webp" alt="Clicking the icons at the bottom of the sidebar to go from the Personal space to Work, to Reading and back: each has its own landscape, favorites and tabs"></picture></a></p>

### Split view

Drag a tab onto the page. Up to four tabs, side by side or stacked.

<p><a href="docs/screenshots/split-view.webp"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/screenshots/split-view-still.webp"><img width="100%" src="docs/screenshots/split-view.webp" alt="Dragging a tab from the sidebar onto a mailbox: the story in that tab opens beside the letters, in split view"></picture></a></p>

### Peek

Links from pinned tabs and favorites to other sites open in a card over the page. Shift-click any link to peek it too. <code>Esc</code> closes it, <code>⌘O</code> keeps it as a tab.

<p><a href="docs/screenshots/peek.webp"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/screenshots/peek-still.webp"><img width="100%" src="docs/screenshots/peek.webp" alt="Clicking a link in a favorite, which opens in Peek, a card over the page, and closing it again, in the dark theme at night"></picture></a></p>

### Command bar

<code>⌘T</code> opens a tab, searches, switches to an open tab or runs a command.

<p><a href="docs/screenshots/command-bar.webp"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/screenshots/command-bar-still.webp"><img width="100%" src="docs/screenshots/command-bar.webp" alt="Typing a few letters in the command bar to switch to an open tab, and again to go back"></picture></a></p>

### Canvases

<code>⌘⇧2</code> captures part of a page onto a board in your sidebar; ▶ shows a capture live. An alternative to Arc's Easels that works on Windows and Linux too.

<p><a href="docs/screenshots/canvases.webp"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/screenshots/canvases-still.webp"><img width="100%" src="docs/screenshots/canvases.webp" alt="Capturing the weather from a page to a canvas full of plans for a trip, then pressing play on a clock there to see it live"></picture></a></p>

### Floating player

Leave a tab while its video plays and it keeps going in a small player in front of all your apps.

<p><img width="100%" src="docs/screenshots/floating-player.webp" alt="A film playing in a small player over the notes in another tab, with its buttons under the pointer"></p>

### And

- **Little Window:** links from other apps open in a small window. Close it, or keep the page with **Open in** *your space*.
- **Pinned tabs** remember their page; `⌘W` only unloads them.
- **Live folders** fill themselves with your GitHub pull requests or any RSS feed, fetched with your own login.
- **Today tabs** archive themselves after 12 hours (or 24 hours, 7 days, 30 days, never). The sidebar says how many were put away and brings them back.
- **Ads and trackers** are blocked out of the box.
- **Chrome extensions** from the Chrome Web Store, per profile, Manifest V3 ad blockers included.
- **Tested extensions:** uBlock Origin Lite and Dark Reader work. 1Password fills logins: on macOS unlocked by its desktop app, on Linux unlocked by its desktop app when installed as a system package (`.deb` or Arch package, not AppImage) with `yarc` added to `/etc/1password/custom_allowed_browsers`, and on Windows signed in to the extension itself (its desktop app doesn't accept YARC yet). Bitwarden installs and opens; filling a login hasn't been checked yet.
- **Bends** change a site for good: zap parts of it, restyle it, or give it a small script. Arc's Boosts import as Bends.
- **Several windows**, all with the same sidebar.
- **Sync** of your spaces, pinned tabs, favorites, settings and history between your computers, end-to-end encrypted, through Google Drive, OneDrive, Dropbox, iCloud Drive, a folder you already sync, your own server, or directly between computers on the same network. No YARC account and no YARC server. [How it works](docs/history-sync.md).
- **AI apps** like Claude Code, Cursor and Codex can read and use the tabs of the spaces you choose, and your Bends, over MCP, on your computer only. They ask before going to new sites after reading, typing passwords, or sending most forms, and a bar at the top of the window shows when they're at work, with Pause and Stop. Off until you turn it on in **Settings → AI Apps**. [How it works](docs/agents.md).
- **Import** from Arc, Zen, Chrome, Edge and Brave, or a bookmarks file from any browser. *Export Everything* takes it all with you if you leave.
- **Reader:** a book in the address field shows an article without the rest of the page, in the light of your space. `Esc` gives the page back.
- Find in page, a `Ctrl+Tab` switcher, the Library, light and dark themes, and *Open in Chrome* for the odd site that needs it.

## Install

Download from the **[Releases page](https://github.com/yenebeb/yarc/releases/latest)**, whose Download table links the file for your computer:

| Platform | File |
| --- | --- |
| macOS 13+, Apple silicon | `YARC-<version>-arm64.dmg` |
| macOS 13+, Intel | `YARC-<version>-x64.dmg` |
| Windows 10 / 11 | `YARC-Setup-<version>-x64.exe` (`-arm64.exe` on ARM) |
| Linux | `YARC-<version>-x86_64.AppImage`, or `YARC-<version>-amd64.deb` for Debian and Ubuntu |

YARC isn't signed by Apple or Microsoft yet ([code signing policy](#code-signing-policy)), so the first launch needs one extra click:

- **macOS:** drag YARC to Applications and open it once. Then go to **System Settings → Privacy & Security** and click **Open Anyway**.
- **macOS, with Homebrew:** `brew install --cask yenebeb/yarc/yarc` installs the same app; the first launch still needs **Open Anyway**.
- **Windows:** when SmartScreen says *"Windows protected your PC"*, click **More info → Run anyway**. No admin rights needed.
- **Windows, with winget:** `winget install YenebebSchwarze.YARC`. It can be up to a week behind; YARC updates itself after the first start.
- **Linux:** `chmod +x` the AppImage and run it. On Ubuntu 24.04+ you may need to allow unprivileged user namespaces for Chromium's sandbox.
- **Debian, Ubuntu (22.04+), Mint:** add YARC's apt repository once, and it updates with the rest of your system: `sudo curl -fLo /etc/apt/sources.list.d/yarc.sources https://github.com/yenebeb/yarc/releases/latest/download/yarc.sources && sudo apt update && sudo apt install yarc`.
- **Arch Linux, Omarchy:** install it as a package instead, with a launcher entry (needs `base-devel`): `curl -LO https://github.com/yenebeb/yarc/releases/latest/download/PKGBUILD && makepkg -si`. Run `yarc-update` to get a new version.

To make YARC your default browser, run *Make YARC the Default Browser* from the command bar.

<details>
<summary><b>Updates</b></summary>

YARC checks for a new version at startup and every hour (turn it off in **Settings → General**).

- **macOS and Windows** download updates in the background and install them when you quit. A *Restart to Update* pill in the sidebar installs one now. Updates are signed and checked before they install.
- **macOS** may ask again for camera, microphone or screen recording after an update, because the builds have no Apple Developer ID. If YARC can't write to its own folder, it downloads the new `.dmg` instead.
- **Linux** shows an *Update Available* pill; download the new AppImage yourself, run `sudo apt update && sudo apt upgrade` if you added the apt repository, or `yarc-update` with the Arch package.

</details>

## Moving from Arc

<p><picture><img src="docs/screenshots/readme/moving.svg" width="100%" height="100" alt=""></picture></p>

Import your Arc spaces, tabs and history into YARC in one step.

**Arc closed on 22 December 2026, and the import still works.** Arc no longer opens, but its files stay on disk, and that is all YARC reads.

1. Install YARC.
2. Press `⌘T` and run **Import from Arc**.

Your spaces, profiles, favorites, pinned tabs, folders, Today tabs, archive and history appear in the sidebar. On the Mac Arc was signed in on, your Boosts come over too, as **Bends**: YARC's per-site changes to how a page looks and behaves (their zaps, styles, font, text size and colours; colours come close, not identical). YARC offers them after the import, and they are always under **Settings › Import & Export › Bring Boosts from Arc…**. Moving to another computer? Copy `~/Library/Application Support/Arc` over, then pick **Use a Different Copy…** in the import. That folder doesn't hold your Boosts: bring those over on the Mac Arc ran on (below), then move the Bends with sync or as exported files.

Not imported:

- **Passwords and logins:** Arc had to be open to export them (`arc://settings/passwords` → ⋮ → Export). If you made that export before it closed, import the file into a password manager.
- **Easels:** they lived on Arc's servers. Only the ones you exported from Arc's Library before it shut down are left.
- **Notes:** YARC doesn't have these yet.
- **Boosts made before 2023** (the ones with their own folder of files): paste their styles and script into a new Bend.
- **Extensions:** reinstall them from the Chrome Web Store.

Arc's Little Arc is called **Little Window** in YARC.

## Leaving YARC

Leaving should be as easy as joining. Press `⌘T` and run **Export Everything** (also in **Settings › Import & Export**). It writes one folder:

- **Bookmarks.html**: every space's pinned tabs, folders and open tabs, and your favorites. Every browser imports it as a bookmarks HTML file.
- **History.csv**: every visit. Browsers don't import history from a file, so it is yours to keep or open in a spreadsheet.
- **Extensions.html**: a Chrome Web Store link for each extension, to install them again.
- **Bends**: as user styles (Stylus) and userscripts (Tampermonkey, Violentmonkey).

YARC keeps no passwords, so there are none to export; sign in again on your sites. Then pick your new default browser in your system's settings and delete YARC like any other app.

## Keyboard shortcuts

Arc's shortcuts work. **Mod** is `⌘` on macOS and `Ctrl` on Windows. The full list is also in **Settings → Keyboard Shortcuts**, where you can change them: click one and press the new keys. They follow the letters on your keyboard, so they work on AZERTY, QWERTZ and Dvorak too.

<details>
<summary><b>All shortcuts</b></summary>

| Action | macOS | Windows |
| --- | --- | --- |
| New tab (command bar) | `⌘T` | `Ctrl+T` |
| Edit URL | `⌘L` | `Ctrl+L` / `Alt+D` |
| Toggle sidebar | `⌘S` | `Ctrl+S` |
| Copy URL | `⌘⇧C` | `Ctrl+Shift+C` |
| Copy URL as Markdown | `⌘⇧⌥C` | `Ctrl+Shift+Alt+C` |
| New window | `⌘N` | `Ctrl+N` |
| New Little Window | `⌘⌥N` | `Ctrl+Alt+N` |
| Close tab (unload if pinned) | `⌘W` | `Ctrl+W` / `Ctrl+F4` |
| Reopen closed tab | `⌘⇧T` | `Ctrl+Shift+T` |
| Pin / unpin tab | `⌘D` | `Ctrl+D` |
| Clear unpinned (Today) tabs (twice to clear tabs in use) | `⌘⇧K` | `Ctrl+Shift+K` |
| Next / previous tab | `⌘⌥↓` / `⌘⌥↑` | `Ctrl+Alt+↓` / `Ctrl+Alt+↑` |
| Recent-tab switcher | `⌃Tab` / `⌃⇧Tab` | `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| Next / previous space | `⌘⌥→` / `⌘⌥←` | `Ctrl+Alt+→` / `Ctrl+Alt+←` |
| Switch to space 1–9 | `⌃1–9` | `Alt+1–9` |
| Go to sidebar item 1–8 (9 = last) | `⌘1–9` | `Ctrl+1–9` |
| Next / previous area: page, sidebar, address | `F6` / `⇧F6` | `F6` / `Shift+F6` |
| Add split view | `⌃⇧=` | `Ctrl+Shift+=` |
| Close split view | `⌃⇧-` | `Ctrl+Shift+-` |
| Find in page / next / previous | `⌘F` / `⌘G` / `⌘⇧G` | `Ctrl+F` / `F3` / `Shift+F3` |
| Read an article without the rest of the page | `⌘⌥R` | `F9` |
| History | `⌘Y` | `Ctrl+H` |
| Clear browsing data | `⌘⇧⌫` | `Ctrl+Shift+Delete` |
| Downloads | `⌘⌥L` | `Ctrl+J` |
| Library | `⌘⇧L` | `Ctrl+Shift+L` |
| Developer tools | `⌘⌥I` / `F12` | `Ctrl+Shift+I` / `F12` |
| Reload / hard reload | `⌘R` / `⌘⇧R` | `Ctrl+R` or `F5` / `Ctrl+Shift+R` or `Ctrl+F5` |
| Zoom in / out / reset | `⌘=` / `⌘-` / `⌘0` | `Ctrl+=` / `Ctrl+-` / `Ctrl+0`, or `Ctrl` and the mouse wheel |
| Back / forward (hold the button for the last pages) | `⌘[` / `⌘]` | `Alt+←` / `Alt+→` |
| Full screen | `⌃⌘F` | `F11` |
| Print | `⌘P` | `Ctrl+P` |
| Save page as | `⌘⇧S` | none |
| View page source | `⌘⌥U` | `Ctrl+U` |
| Settings | `⌘,` | `Ctrl+,` |
| New folder | `⌘⌥⇧N` | `Ctrl+Alt+Shift+N` |
| Duplicate tab | `⌘⇧D` | `Ctrl+Shift+D` |
| Capture part of the page to a canvas | `⌘⇧2` | `Ctrl+Shift+2` |
| Open in Chrome | `⌘⌥O` | `Ctrl+Alt+O` |

In the command bar: `Shift+Enter` opens the row in a split view, `Alt+Enter` (`⌥⏎`) in a new tab, even while you are changing the address of this one, and the shortcut that opened the bar closes it. In a Little Window: `Mod+O` moves the page into the main window, `Mod+Shift+O` picks the space, `Mod+W` closes it; `Mod+L`, `Mod+F` and the reload, zoom, back and forward shortcuts work on its page. In Peek: `Esc` or `Mod+W` closes it, `Mod+O` opens the page as a tab. In Settings, the Library and other panels: `Esc` or `Mod+W` closes the panel.

In the sidebar, after `F6`: the arrow keys move between tabs, `←` and `→` close and open a folder, `Enter` opens, `F2` renames, `Shift+F10` (or the menu key) opens the menu, `Tab` goes to the next part and `Esc` back to the page.

</details>

## How YARC is built

<p><picture><img src="docs/screenshots/readme/built.svg" width="100%" height="100" alt=""></picture></p>

### Why Electron

YARC is [Electron](https://www.electronjs.org/): Chromium with an app around it. For a browser made by one person, that buys the things that matter most:

- **Security updates out of the box.** Almost every browser zero-day is in Chromium or V8. Electron ships those fixes as patch releases, usually within a day or two of Chrome, and YARC merges and releases them automatically. A Chromium fork would mean rebasing on every Chrome release, with builds that take hours.
- **Real Chromium.** Sites behave as in Chrome, Google sign-in and company SSO work, and extensions come from the Chrome Web Store.
- **One codebase** for macOS, Windows and Linux.

It costs less than its reputation says. With the same 8 pages open, Chrome used 746 MB and YARC 844 MB; the difference is YARC's sidebar, panels and ad blocker. What it does cost: no Netflix, Disney+ or Spotify web (no Widevine), and new Chromium features arrive a few weeks later.

[Why Electron, what it costs, and how we measured](docs/why-electron.md)

### AI writes code here. People decide what ships.

Much of YARC is written with an AI coding assistant, and the commits made that way say so in a `Co-Authored-By` line.

**Why.** We think this is how software will be built, and it is fast: Arc's shutdown date doesn't move, and one person in their spare time would not have had a browser ready for it otherwise.

**How.** Fast only helps if what comes out is good, so AI-written code gets no shortcut:

- **Every change is a pull request**, read by a maintainer before it merges. `main` accepts nothing else, from anyone.
- **The tests have to pass:** type checks, unit tests, and end-to-end tests that drive the real app on Windows and Linux.
- **A contributor's change needs a maintainer's sign-off** for that exact commit. A new commit removes it.
- **A release goes out only when every commit in it passed those checks**, verified again when it is built. An automated review can add a report; it can never sign a change off.
- **The AI's instructions are public:** [CLAUDE.md](CLAUDE.md) holds the code rules and the decisions it must not undo.

The whole pipeline is in [docs/security-review.md](docs/security-review.md).

Contributing with an AI assistant is welcome on the same terms. You answer for what you submit: understand it, run it, and expect it to be reviewed like any other code.

## Contributing

YARC is one person's spare-time project, so every hand on deck counts. Pick where to come aboard:

<p><a href="https://github.com/yenebeb/yarc/issues/new?template=bug.yml"><img src="docs/screenshots/readme/bug.svg" width="48" height="54" align="left" alt=""><b>Bug report</b></a><br>
Report a leak: something is broken</p>

<p><a href="https://github.com/yenebeb/yarc/discussions/categories/ideas"><img src="docs/screenshots/readme/ideas.svg" width="48" height="54" align="left" alt=""><b>Ideas</b></a><br>
Chart a course: a feature you miss from Arc, or a new idea</p>

<p><a href="https://github.com/yenebeb/yarc/discussions/categories/q-a"><img src="docs/screenshots/readme/qa.svg" width="48" height="54" align="left" alt=""><b>Q&amp;A</b></a><br>
Ask in the harbour: how do I…?</p>

<p><a href="https://github.com/yenebeb/yarc/discussions/categories/show-and-tell"><img src="docs/screenshots/readme/show.svg" width="48" height="54" align="left" alt=""><b>Show and tell</b></a><br>
Show your treasure: Bends, setups, tools you made</p>

<p><a href="https://github.com/yenebeb/yarc/discussions/categories/general"><img src="docs/screenshots/readme/general.svg" width="48" height="54" align="left" alt=""><b>General</b></a><br>
Talk on deck: anything else</p>

Upvotes in Ideas are the stars YARC steers by: the ideas with the most are built first, and one that's going to be built becomes an issue.

- **Correct the notes:** [docs/arc-reference.md](docs/arc-reference.md) collects what we know about how Arc behaves. If it's wrong, say so.
- **Send a pull request.** For anything bigger than a fix, post it in [Ideas](https://github.com/yenebeb/yarc/discussions/categories/ideas) first so the work isn't wasted.

Found a vulnerability? Report it privately, as [SECURITY.md](SECURITY.md) says.

### Your first pull request

```bash
pnpm install
pnpm dev
```

1. Make the change on a branch, with signed commits (`main` only takes verified signatures).
2. Run `pnpm typecheck && pnpm test && pnpm test:e2e`.
3. Open the pull request. Its description needs a `## What's New` section: one line, in a user's words, about what they can now do. Write `none` if they won't notice.
4. CI runs and the security gate classifies the change. A maintainer reviews it and signs off on the commit.
5. It is squash-merged, and ships in the next daily release.

Where things are: building, releasing and how the code fits together in [docs/development.md](docs/development.md), the look in [docs/design.md](docs/design.md).

**Planned, and open for help:** Notes, and code signing to remove the install warnings.

## FAQ

**Arc has shut down. Can I still move over?**
Yes. Since 22 December 2026 Arc no longer opens, but its files stay on disk, and YARC imports from those ([Moving from Arc](#moving-from-arc)). Passwords and Easels are the exception: they only come along if you exported them from Arc before it closed.

**Is there an Arc browser for Windows and Linux?**
YARC runs on macOS, Windows and Linux, with Arc's sidebar, Spaces and shortcuts on all three.

**How do I export my Arc tabs and spaces?**
You don't need to: YARC reads them straight from Arc's own files. Install YARC, press `⌘T` (`Ctrl+T` on Windows) and run **Import from Arc**.

**Is YARC private?**
It collects nothing: no telemetry, no account, no servers. It only goes online on its own to check for updates, of itself and of the extensions you installed, and to refresh its lists of ads to block and AI-written sites to point out. What you type in the command bar goes to the search engine you chose, and no other, for its suggestions.

**Can I sign in to Google?**
Yes, including company SSO. Only sites that demand *managed* Google Chrome won't work; use *Open in Chrome* for those.

**Does it sync with my Google account, or between my computers?**
Google only lets Chrome use Chrome Sync, so use *Import from Chrome* once instead. Your spaces, pinned tabs, favorites, settings and history can sync between your own computers, encrypted, through Google Drive, OneDrive, Dropbox, iCloud Drive, a folder you already sync or your own server: **Settings → Sync**. Today tabs and canvases stay on each computer.

**Why Electron? Is it written by AI?**
Both are answered in [How YARC is built](#how-yarc-is-built).

**Do I need an ad-blocker extension?**
No, blocking is built in. If you'd rather use your own, Manifest V3 blockers like uBlock Origin Lite block too.

**Who makes YARC?**
One person, in their spare time. YARC is independent and not affiliated with The Browser Company; "Arc" is their trademark.

<details>
<summary><b>Where does YARC keep my data?</b></summary>

| | Windows | macOS |
| --- | --- | --- |
| App data | `%APPDATA%\YARC` | `~/Library/Application Support/YARC` |
| Sidebar, spaces, settings | `state.json` | `state.json` |
| Where Back and Forward lead in each tab: addresses and titles | `tab-histories.json` | same |
| History, per profile | `Profiles/<id>/history.sqlite` | same |
| Extensions, per profile | `Profiles/<id>/Extensions` | same |
| Extensions' blocking rules, per profile | `Profiles/<id>/Extension Rules` | same |
| Canvases (deleted ones stay in `.trash` for 30 days) | `Profiles/<id>/Canvases` | same |
| Sync: this computer's random ID, the key derived from your sync password, and the sign-in for your cloud drive or server | `Sync/device.json`, `Sync/key.json` (DPAPI-protected) | same (not encrypted, like the cookies and history) |
| Sync: the spaces and settings last merged from your other computers | `Sync/sidebar.json` | same |
| Cookies, site storage, cache | `Partitions/profile-<id>` | same |
| The token AI apps connect with | `agent-token` | same |
| Error log | `logs\main.log` | `~/Library/Logs/YARC/main.log` |

</details>

## Code signing policy

YARC has applied to SignPath Foundation for a certificate to sign its Windows installers. Until that is granted, they are unsigned.

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

- **What is signed:** the Windows installers of a release (`YARC-Setup-<version>-x64.exe` and `-arm64.exe`), and only as [the release workflow](.github/workflows/release.yml) built them from this repository on GitHub's own runners. Nothing built anywhere else is signed.
- **Committers and reviewers:** [@yenebeb](https://github.com/yenebeb). `main` changes only through pull requests, and a contributor's change to anything but documentation merges only after a maintainer has reviewed and signed off that exact commit ([docs/security-review.md](docs/security-review.md)).
- **Approvers:** [@yenebeb](https://github.com/yenebeb) approves each release before it is signed.
- **Privacy:** YARC collects nothing and has no servers. By itself it only goes online to keep itself current: new versions from GitHub, its ad-blocking lists, the list of AI-written sites, and updates of the extensions you installed. Everything else happens when you ask for it. The whole [privacy policy](https://yenebeb.github.io/yarc/privacy.html), which also links the policies of the services those requests reach.
- **Something wrong with a signed file?** Report it as [SECURITY.md](SECURITY.md) says.

## License

[GPL-3.0-or-later](LICENSE). See [NOTICE](NOTICE) for the Arc trademark.

<br>

<p><picture><img src="docs/screenshots/readme/first-light.svg" width="100%" height="240" alt="Sunrise over the same harbour: YARC lies at anchor, and on the pier her pirate keeps watch while Arc's old captain drinks his coffee"></picture></p>

<p align="center"><b>There's room on board.</b><br>
<a href="https://github.com/yenebeb/yarc/releases/latest">Download&nbsp;YARC</a> · <a href="#moving-from-arc">Bring&nbsp;your&nbsp;Arc&nbsp;tabs</a> · <a href="https://github.com/yenebeb/yarc/discussions">Say&nbsp;hello</a></p>
