# Bends: restyle and rewire any site (built)

**Status, 2026-11-30.** Built, all four phases of the plan in one pull request; section 10 says what is built, how it was tested and what was left out. Lines marked **Decided by the build** are choices the design left open or got wrong. The design below is from 2026-11-29: the screens are drawn on a design canvas (Look, Zap, Code and When in the editor, the address-field popover, the Library list, the Arc import sheet, the shared-Bend review sheet), and Arc's side was worked out from Arc 1.174.2 on a Mac: its app bundle and the copy of Boosts it keeps on disk.

A Bend is YARC's answer to Arc's Boosts: a per-site change to how a page looks and behaves. Every Boost a user has can become a Bend. Arc stops working on 2026-12-22, which sets the order of work (see the plan).

---

## 1. What Arc's Boosts did

From `docs/arc-reference.md` (Boosts, macOS only), Arc's app and its data.

- **A Boost belongs to one site.** `hostPattern` is one exact host: no path, no wildcard, no list. Several Boosts can exist for a host; one is active.
- **What it can hold:** a colour scheme (the colour wheel), a font, letter case, text size, zaps (hidden elements), CSS and JavaScript.
- **Colour is not CSS.** Arc's own browser engine takes a 4×5 colour matrix and a forced light or dark scheme per host. The app works the 20 numbers out from the wheel. A whole-page matrix also recolours photos and video.
- **Zaps, font and case are generated CSS.** A zap is the selector followed by `{ display: none !important; }`. Font and case are one rule on every element except icons.
- **Text size** is a per-host zoom factor.
- **Fonts** are a fixed list of 20 macOS system fonts, by family name. No font file travels with a Boost.
- **The Zap picker** proposes up to 15 selectors for the element under the pointer, preferring ids, readable class names, `data-testid`, `aria-label` and `role` over generated class names, and offers "Zap all related elements".
- **Sharing** made an immutable snapshot on Arc's server and a link, `arc.net/boost/<id>`. A Boost with JavaScript could not be shared. Installing one made a copy marked `installed`.
- **Storage is Arc's server.** There is no Boosts file. A Mac holds a cached copy (section 3). Boosts needed an Arc account.
- **Not available:** on Windows, in Incognito, for more than one site, by Space, or with any condition.
- **Before 2023** Boosts were small extensions (a content script and a stylesheet in a folder). Those can no longer be edited in Arc.

What users ran into, from the write-ups read for this design: selectors break when a site is redesigned and nothing says so; the wheel can't set brightness or contrast and tints pictures; there is no export, so moving a Boost anywhere means copying CSS by hand; scripts can't be shared at all.

In 2024 a flaw in the server that stored Boosts let a Boost be pointed at another account, which ran its script in that person's browser (CVE-2024-45489). After that, scripts stayed off on other devices until turned on there. Section 6 takes both lessons.

---

## 2. What a Bend is

One Bend is one small piece of plain text:

```json
{
  "bend": 1,
  "id": "5f0c2e9a-51a9-4d0e-9a57-0c1e2f6d8a44",
  "name": "Calm Trailhead",
  "by": "",
  "on": true,
  "sites": ["trailhead.test", "trailhead.blog/stories"],
  "when": { "spaces": ["Personal"], "appearance": "any", "frames": false, "incognito": false },
  "look": {
    "appearance": "dark",
    "wash": { "main": "#2f6b52", "second": "#d9a441", "amount": 0.62, "flip": false, "sparePhotos": true },
    "brightness": 1,
    "contrast": 1.08,
    "font": { "family": "Charter", "fallbacks": ["Cambria", "Georgia", "serif"] },
    "zoom": 110,
    "case": "none"
  },
  "zaps": [
    { "selector": "aside.trending", "mode": "hide", "label": "Trending sidebar",
      "anchors": { "role": "complementary", "text": "Trending" } }
  ],
  "css": "article { max-width: 62ch }",
  "script": { "code": "…", "runAt": "ready", "on": true },
  "from": { "arc": "<Boost id>", "wheel": { "primaryHueDegrees": 148 } }
}
```

- **`sites`** uses the matcher Traffic Control already has (`src/shared/link-routes.ts`): a host covers its subdomains, a host with a path covers that path and below. `*` is every site.
- **`when`** narrows it: some Spaces, YARC's light or dark appearance, embedded frames, Incognito.
- **Several Bends can match a page.** They apply in an order the user sets; where two disagree, the later one wins.
- **`zaps[].mode`** is `hide`, `blur` (until hovered) or `dim`.
- **`zaps[].anchors`** record what the element was: its role, a few words of its text, where it sat. When the selector finds nothing, YARC looks for the anchors and offers the element again.
- **`script.on`** says the author means the script to run. Whether it runs on this computer is kept outside the Bend, per computer (section 6). **Decided by the build:** the editor's one switch says both: turning a script on here also sets `script.on`, so a file that brings a script marked as not to run can still be started.
- **`from`** remembers the Boost a Bend was imported from, so importing twice updates it, and keeps Arc's wheel numbers so a better colour conversion can be applied later.

**Decided by the build: what the example above leaves out.**
- `look.case` is `none`, `lowercase`, `uppercase` or `capitalize`: CSS's own words, which are also what Arc stored, so nothing is translated on import or into a stylesheet. A look field that is left out is the site's own (`appearance` has no "site" value).
- `when.spaces` holds space ids, not names: an id is the same on every computer once spaces are linked (it is what the sync calls the space), and a name can change. An empty list is every Space.
- Two more fields. `order`, a number, is the Bend's place among the Bends of a page; it is inside the Bend so the order syncs with it and needs no list of its own. `network` lists the hosts the Bend's styles may load from: `*` for a Bend made here or brought from Arc (it loaded freely there), nothing for one added from a file.
- Every Bend goes into the library through the same check that reads a file (`validBend`), so the same Bend always reads the same and the sync never mistakes a reordered key for a change.

**On disk:** a folder per Bend under YARC's data folder: `Bends/<id>/bend.json`, `style.css`, `script.js`, written by `core/` with `writeFileAtomic`. Ordinary files, so "Open in your editor" edits them in place and YARC applies each save. The last 20 saved versions are kept beside them.

**Decided by the build:** a version is kept when the editor closes and before a sync, an import or going back to an earlier version replaces the Bend, not on every keystroke: the editor saves as you go, and twenty keystrokes are not twenty versions. What stays on one computer (which scripts run here, which zaps were found missing and since when, how often a script failed) is `Bends/local.json`, beside the Bends and in none of them.

**Decided 2026-11-29: the user chooses the Spaces.** Making a Bend, importing Boosts and adding a shared Bend each ask: This Space or All Spaces. The answer is `when.spaces`, and it can be changed later under When. There is one library, not one per profile, so a Bend made for one Space is not lost in another.

---

## 3. Bringing Boosts over

**Where they are.** `~/Library/Application Support/firestore/Arc/bcny-arc-server/main/`: a LevelDB database (snappy-compressed tables and a write-ahead log), the offline cache of Arc's server database. Boosts are the documents in collection `boosts`, one per Boost, keyed by its id. Each value is a protobuf holding these fields, all text unless noted:

| Field | Holds |
|---|---|
| `hostPattern` | the host |
| `title`, `author` | both empty on a Boost the user made |
| `type` | `edited` or `installed` |
| `isActive` | the text `"true"` or `"false"` |
| `createdDate`, `lastModified` | ISO 8601, UTC |
| `featuresUsed` | a list: `css`, `colorScheme`, `font`, `textTransform`, `textZoom`, `zaps` (and presumably `js`) |
| `forkedFromBoostID`, `forkedFromSnapshotID` | on installed Boosts |
| `creatorID` | the Arc account; not imported |
| `data` | a JSON document, below |

`data`:

| Key | Holds |
|---|---|
| `zaps` | list of CSS selectors, always present |
| `css`, `js` | text |
| `font` | `{ "family": "Helvetica Neue" }` |
| `textTransform` | `capitalize`, `uppercase` or `lowercase` |
| `textZoom` | `{ "level": 150 }`, a percentage |
| `colorScheme` | `{ "colorWheelDriven": { "_0": { … } } }`; a second case, `themeDriven`, exists in Arc's code and was never seen in data |

**Decided by the build: the key layout** found in the real cache differs from what was guessed (path segments are tagged `BE`, table blocks are uncompressed there) and is written down in `docs/arc-data-format.md` section 7b.

The wheel (`_0`): `primaryHueDegrees`, `primarySaturation` (0 to 1), `secondaryHueOffset` (degrees, 45 by default), `invertLightness`, optional `baseAppearance` (`{ "dark": {} }` or `{ "light": {} }`), optional `advancedSettings` (`lightnessShift`, `preservedLightness`, `preservedSaturation`).

**The importer** is `src/main/importers/arc-boosts.ts`: a reader for that database in YARC's own code (LevelDB tables and log, snappy, the protobuf wire format), about 200 lines and no dependency. It only reads; Arc can be open or closed. It joins `importArc` in `src/main/importers/index.ts`, with its own row in the tour's import choices and in Settings.

**Decided by the build:**
- The reader came to 360 lines, so the mapping below is its own file, `src/main/importers/boost-to-bend.ts`: one file reads bytes, the other knows what a Boost means.
- It checks each block's CRC32C and skips what fails, because Arc may be writing the file; it reads every table and log and lets the highest sequence number win instead of reading the MANIFEST.
- After **Import from Arc** the sheet opens by itself when the copy holds a Boost worth bringing. The tour's row brings them all for every Space, on or off as they were in Arc, without a question: the tour has no Space to mean by "this" yet.
- A test run never reads the real copy: under `YARC_TEST` the reader gets the folder the test made (`YARC_ARC_BOOSTS`), or none.

| In Arc | In a Bend | Applied as | Match |
|---|---|---|---|
| `hostPattern` | `sites` | the same host | same |
| `isActive` | `on` | kept | same |
| `title`, `author` | `name`, `by` | an unnamed Boost takes its site's name | same |
| `type`, `forkedFrom…` | `from.arc` | kept, so a second import updates | same |
| `zaps` | `zaps[].selector`, mode `hide` | `selector { display: none !important }` | same |
| `css` | `css` | user stylesheet, after the zaps | same |
| `js` | `script.code` | run when the page is ready, in its own sandbox; arrives off | same once on, except a script that reads the site's own JavaScript variables, which a sandbox hides |
| `font.family` | `look.font` | Arc's rule, plus fallbacks for other systems | same on a Mac |
| `textTransform` | `look.case` | `text-transform` | same |
| `textZoom.level` | `look.zoom` | page zoom for the site | same |
| `baseAppearance` | `look.appearance` | emulated `prefers-color-scheme` on the tab | same |
| the wheel | `look.wash`, numbers kept in `from.wheel` | a colour matrix over the page | close, not identical |
| `themeDriven` | `look.wash.follow` | the wash takes the Space's colour | untested |
| `--arc-palette-*` in CSS | the CSS, unchanged | YARC sets the same variable names from the Space's colours | close; the list of names is to confirm |
| pre-2023 extension Boosts | a whole Bend | a zip of the folder, or its `manifest.json`, through the review sheet (section 6) | same once its script is on |

**Colour is the one thing redrawn.** Arc's formula from wheel to matrix is inside its app. **Decided 2026-11-29: close is enough.** `look.wash` maps main to the primary hue and saturation, second to the hue plus the offset and `flip` to `invertLightness`, and the import sheet says colours come close. Arc's numbers stay in `from.wheel` in case a closer conversion is ever wanted.

**Decided by the build:** an imported wash gets amount 0.6 and leaves photos and video alone. Arc tinted pictures too, which is one of the things its users complained about (section 1), and the switch is one click away for whoever wants it as it was.

**Fonts on other systems.** Each of Arc's 20 fonts gets a fallback list (Helvetica Neue → Arial; DIN Alternate → Bahnschrift; Charter → Cambria, Georgia; Palatino → Palatino Linotype; Chalkboard → Comic Sans MS; and so on), to be checked on real Windows and Linux machines.

**Decided by the build:** the list (`FONTS` in `src/shared/bends.ts`) is 27 macOS fonts, not Arc's exact 20: Arc's list would have had to be traced out of its app, which YARC doesn't do beyond what an import needs. A Boost with a font that isn't on the list keeps the font's name and falls back to the system's own font elsewhere. The same list is the editor's font menu.

**What can be missing.** The cache is trimmed by Arc and is empty if the user never signed in to Arc on that Mac. The sheet says so and offers Scan Again after the user opens Arc and visits the site. Arc for Windows never had Boosts, so there is nothing to read there; imported Bends reach Windows through sync.

**Decided 2026-11-29: YARC never asks Arc's server.** Boosts come from the copy on the Mac, or as files the user imports. A shared Boost that was never installed has to be installed in Arc first.

**Scripts arrive off.** The import sheet marks each Boost that has one.

---

## 4. How a Bend reaches a page

Arc did this inside its engine. YARC does it from outside with what Electron gives every platform.

1. **A page starts loading.** `features/bends.ts` keeps an index of Bends by host in memory. Most pages match nothing; that lookup is all they cost.
2. **Before the first paint.** A frame preload (`src/preload/bends.ts`, the pattern of `adblock-scriptlets.ts`) asks once over `PAGE_IPC.bends` and gets one stylesheet: zaps, then the look, then each Bend's CSS, in order. It inserts it at user origin, so the page never flashes unbent. Zoom and the forced colour scheme are set on the tab (`core/page-devtools.ts`).
3. **When the page is ready.** Scripts that are on, on this computer, run, each in an isolated world of its own. Errors and console lines go to the Bend's console in the editor, read by main from the tab's console messages by the script's source name, so the script needs no channel of its own.
4. **While editing.** The stylesheet is swapped in place (`insertCSS`, then `removeInsertedCSS` of the old key), without a reload. Zaps are counted only while the editor or the popover is open (`withPanelData`).
5. **When something breaks.** Reload Without Bends. A script that fails three loads running pauses itself. A zap that finds nothing says so.

**Decided by the build: how the steps above came out.**
- **Who asks, and when.** A page asks once, synchronously, from its top frame, so its stylesheet is in before the first paint.
- **Frames are left out (2026-11-30).** Electron runs a preload in a frame inside a page only with `nodeIntegrationInSubFrames`, which YARC's own lint rule forbids as a weakened web preference, so nothing of a Bend reaches a frame and main answers only a page's top frame. `when.frames` stays in the format and does nothing; the When tab doesn't offer it. `test/e2e/bend-walls.spec.ts` checks that no frame is reached. A page's wash still covers its frames, because it is a filter on the page itself.
- **The asking frame names its address and main compares** it with what Chromium says the frame is showing (the part after `#` aside); a difference is refused. Main never takes the address on trust and never answers for another one.
- **Zoom is the site's zoom**, as Chromium keeps it per host. A Bend's size is set each time a page of the site loads and taken back when the Bend no longer applies; ⌘+ and ⌘− on a bent site last until its next load.
- **Forced light or dark** is the DevTools protocol's emulated `prefers-color-scheme` on the tab. Opening DevTools takes the debugger away, so the scheme is lost while it is open and set again when it closes.
- **Counting zaps and finding a lost one** is done by the frame preload when main asks, with the selectors sent as data; nothing made from a selector is ever run as code. The picker is a fixed script (`zapTargetAt` in `core/page-scripts.ts`) that gets three numbers.
- **No two Bends ever share a world.** A thousand world ids are kept for Bends, one per Bend. A deleted Bend's id goes to the next Bend that needs one: a script only starts in a new document, where that world is new too. With a thousand scripted Bends at once, the next one's script doesn't run.
- **A script taken back before its moment never starts.** One waiting for the page to be ready or idle is called off when its Bend is switched off, deleted or no longer allowed to run on this computer.
- **A script failed a load** when it threw while it ran; the preload reports that and how long it took (`PAGE_IPC.bendRan`, accepted only for a Bend that page was given). Console lines are read from the tab's console by source name, as designed. `runAt` is `start` (before the page's own scripts, when there is no document yet), `ready` or `idle`.
- **Reload Without Bends** lasts for the one load it starts; the next load of that tab is bent again.
- **While YARC is light or dark** means the Space's own appearance when it has one, else the system's. A Space whose appearance is changed shows it on a page's next load.

**The wash** is an SVG `feColorMatrix` filter on the page's root element. With `sparePhotos`, `img`, `video`, `picture` and `canvas` get the inverse matrix, which brings them back to their own colours.

**Decided by the build: the wash's formula** (`src/shared/bend-wash.ts`). Each pixel moves from its own colour towards a two-colour version of itself by the amount: light parts go to a tint of the main colour, dark parts to a shade of the second. Flipped, light goes to a dark shade of the main colour and dark to a light tint of the second, and what is kept of the page's own colour is inverted with its hue turned back, so a photo-free page reads as a dark theme and not as a negative. Brightness and contrast are folded into the same matrix, so pictures are brought back by one inverse. `picture` is not given the inverse: its `img` already is, and undoing twice would wash it the other way. At amount 1 every colour lies on one line and there is no inverse; pictures then stay washed. A filter's result is cut off at black and white before the page's filter sees it, so where the inverse would have to go past either (a picture's brightest parts under a strong wash or a low brightness) a spared picture comes close to its own colours, not back to them. CSS has no way to leave a child out of its ancestor's filter, so this stays as designed.

**The font rule** follows Arc's (every element except icons) for imported Bends.

**Tiers.**

| File | Tier | Does |
|---|---|---|
| `src/shared/bends.ts` | shared | types, checking a file, site matching, a Bend to CSS; unit-tested |
| `src/main/features/bends.ts` | open | the library, the index, what the editor and commands do; `bend-screens.ts` (what the screens show), `bend-files.ts` (files in and out), `bend-boosts.ts` (Arc's Boosts) |
| `src/renderer/src/panels/BendEditor.tsx`, `BendsPopover.tsx`, Library tab | renderer | the screens |
| `src/main/core/bend-store.ts` | sensitive | the files, atomic writes, watching for outside edits |
| `src/main/core/page-bends.ts` | sensitive | the one place a Bend's CSS and script reach a page; checks the asking frame and its address |
| `src/preload/bends.ts`, `PAGE_IPC.bends` | sensitive | one question per page, insert, run |
| `src/main/core/page-scripts.ts` | sensitive | a fixed picker script returning selector candidates and anchors |
| `src/main/importers/arc-boosts.ts` | sensitive | the reader in section 3 |
| `src/main/sync/sidebar-map.ts` | sensitive | `bend/<id>` records, last writer wins; a line in `EXPOSURE.sidebar` |

**Decided 2026-11-29: one exception to "fixed scripts only", always sandboxed.** `docs/architecture.md` says page scripts are fixed, so a reviewer can read every one. The user's own script is the one named exception: from the Bends store, on a page they matched, run only by `core/page-bends.ts` and `preload/bends.ts`. `test/unit/architecture.test.ts` and the `yarc-code-from-strings` lint rule allow it there and nowhere else. There is no option to run a script in the page's own world.

A Bend's script must not be able to touch the browser itself. Four walls, each with a test that runs on every build:

1. **The page's process.** The script runs in the tab's renderer, which Chromium sandboxes: no Node, no files, no system. Test: `require` and `process` don't exist in the script's world.
2. **A world of its own.** Each Bend gets its own isolated world, in a range of world ids kept for Bends. It can't see the preload (which holds `ipcRenderer`), YARC's own page scripts, extensions' content scripts, another Bend, or the site's scripts and variables; it shares only the DOM. Test: a value set by the preload, by a YARC page script and by the page is undefined there.
3. **Nothing to call YARC with.** No `window.arc`, no IPC, no extension API. `PAGE_IPC.bends` is asked by the preload, never by the script, and answers only with the Bends for the asking frame's own address. Test: the world has none of those names, and the handler refuses a frame that asks about another address.
4. **Never where YARC lives.** `core/page-bends.ts` refuses `yarc://`, extension, DevTools and extension-store pages itself, whatever a Bend's `sites` say. Test: a Bend for `*` does nothing on `yarc://ui/`.

What a script can do is what any content script can: read and change the page it runs on, including what is typed there. That is why it arrives off and is shown before it is turned on (section 6).

**Proven by the build:** Chromium 156 accepts the filter as a `data:` URL on the root element, and fixed-position elements stay where they were. The four walls hold (`test/e2e/bend-walls.spec.ts`), so scripts run.

**Still to prove:** how many Boost scripts need the site's own variables (none of the Boosts on the Mac this was built on has a script); what a world per Bend costs when several Bends have scripts; what a full-page filter costs on long pages; that the forced colour scheme comes back after DevTools closes (written, not tried).

---

## 5. The screens

Drawn on the design canvas; tokens from `src/renderer/src/tokens.css`, nothing new but three icons (bend, bolt, code) for `icons.tsx`. The bend icon is a knot at its plainest: one line with a single loop in it.

- **Address field.** A Bend button after the shield, `--accent` when a Bend is on, with a `--warning` dot when one needs attention. It opens a popover built like the extensions popover: this site's Bends with switches, Hold to See the Original, Reload Without Bends, New Bend for This Site, All Bends….
- **The editor** is a 320-wide panel floating over the page card at its right edge, so the page stays in view and can be clicked. Four tabs:
  - **Look:** appearance (the site's own, light, dark); two colours and an amount; Leave photos and video alone; Flip light and dark; brightness; contrast; font, size, case.
  - **Zap:** pick on the page (scroll takes in more or less, as Capture does); the chip at the element offers Zap, Zap all like this, Blur, Restyle…; the list shows each zap's count here and its mode, and Pick Again for one that is lost.
  - **Code:** Styles and Script, Pick a Selector, Open in Your Editor; for a script, when it runs, that it lives in its own sandbox, the switch for this computer, and its console. The panel widens to 560 and can move into its own split pane. (**Decided by the build:** it widens; moving it into a split pane is left out, see section 10.)
  - **When:** sites, Spaces, light or dark, frames, Incognito, order on this page. (**Decided by the build:** frames are left out, see section 4.)
- **Library › Bends.** Search, pills (All, This Space, Runs code, From Arc, Needs attention), tall rows with a switch each, Import… and New Bend.
- **Bring Boosts from Arc.** What was found, what each holds, three plain notes (colours are close, fonts fall back, the copy can be incomplete), and All Spaces or This Space.
- **Add this Bend?** What it does in plain words, that its styles load nothing from the network, that a script arrives off, and This Space or All Spaces.
- **Command bar.** "Bend This Site", "Zap Something", "All Bends", "Reload Without Bends"; typing "boost" finds them.

**Decided by the build: the screens.**
- **The Space question for a new Bend** is asked in the editor itself, above its tabs, while the Bend is new: "Use it in: This Space / All Spaces", with This Space chosen, as the drawn header says. It is only shown when there is more than one Space. A new Bend that is closed with nothing in it is thrown away. While it is new the editor's foot also has **Cancel** next to Done, which throws it away whatever it holds (2026-11-30: before, the only way out was More › Delete).
- **The editor's own view is only as big as its panel**, so the page beside and below it stays clickable; it covers the page only while picking.
- **A script is turned on in one place**, the Script view of the editor, where it is shown in full above the switch. The Library, the popover and the review sheet say that it is off; none of them can turn it on.
- **More (…)** in the editor and a right-click in the Library open a menu: turn on or off, export, open in your editor, go back to an earlier version, delete.
- **The editor sends what is typed at most every 40 ms**, and sends it first before anything else it asks about the Bend (turning its script on, a zap, its order, opening its files), so main never acts on a Bend older than the one on screen. It sends only the parts that changed (name, sites, look, zaps, styles, script…), so a part that a sync changed a moment earlier isn't written over by the editor's older copy. Styles or a script longer than a Bend holds (512,000 characters) are refused whole with a line saying so, not cut short.
- **An incognito window can't change Bends**: it lists them, shows the original and reloads without them. In Incognito a Bend's Spaces don't count, because an incognito window has none; only "In Incognito windows" does.

---

## 6. Sharing and safety

**Decided 2026-11-29: no servers, files only.** A `.bend` file is the JSON above with the styles and script inside. The user sends it however they like. YARC fetches nothing itself: opening a `.bend` file, or downloading one from a page like any other file, brings up the review sheet. Spaces, per-computer switches, history and `from` stay out of a shared file; unknown keys are dropped on the way in.

**Other formats in and out:** `.user.css`, `.user.js` and `site##selector` hiding rules, so nothing made here is stuck here.

**Decided by the build: files** (`src/shared/bend-formats.ts`).
- A `.bend` file carries name, author, sites, look, zaps, styles, script, and of the conditions only light-or-dark and frames. The id in a file is ignored: a Bend added from a file is always a new one, so a file can't replace a Bend the user already has.
- Every format comes in through the same review sheet, one Bend at a time, and the answer names the Bend it is for, so a second file arriving meanwhile can't be what gets added. A user style becomes one Bend per set of sites its `@-moz-document` blocks name, so a block's rules stay on its own sites; a block for sites a Bend can't say (`regexp()`) is left out, never widened to every site. A hiding rule that leaves a site out (`~site`) is skipped whole. Further: a userscript keeps its `@match` and `@include` sites and `@run-at`, arrives off like any script, and runs without `GM_` functions (a Bend's script gets the page and nothing more). One with a pattern a Bend's sites can't say (a regular expression, a wildcard in the middle of a host or path), or with an `@exclude` or `@exclude-match`, isn't added at all: as a Bend it would run on pages its author left out. Hiding rules become one Bend per site they name, fifty at most, each with up to 500 zaps; rules that aren't plain CSS selectors (`:has-text()`, scriptlets, exceptions) are skipped.
- Going out, a user style carries the zaps, font, letter case and styles; colours are a filter and text size is a zoom, and neither fits in a stylesheet.
- **Open in Your Editor never uses the system's default action for the script.** On Windows that action is Windows Script Host, which would run `script.js` with the user's whole account, switch or no switch. On macOS the script opens in the default text editor; on Windows and Linux it is shown in its folder for the user to open with an editor. Styles open with the default action.
- Styles or a script that another editor made larger than a Bend may hold are not taken, and the file is left as it is.
- Only a `.bend` file opens the sheet by itself, when it is opened with YARC or when the user downloads it. One a page downloads by itself, with no click, only gets a line saying where to add it: a page may start as many downloads as it likes. The other formats are ordinary files a browser shows; they come in through Library › Bends › Import….
- **The sheet names every site** the Bend is for, not only the first. A file for a whole suffix (`com`, `co.uk`) is refused: it would cover every site under it. At most twenty Bends wait for an answer, the same one never twice, and closing the sheet without answering drops all of them: nothing it held is added later.
- **Open in Your Editor takes only the file the other editor changed**: the styles and the script are compared with what YARC last wrote, each on its own, so a script typed in YARC a moment before isn't replaced by the older one on disk when only the styles were saved there.
- **Open in Your Editor takes saves for half an hour after the last one.** A file left alone that long is no longer being edited; a later change to it is not taken, so it can't carry the yes for a script along.
- **Arc's Boosts from before 2023** (2026-11-30). Those were small extensions, and they still go around as zips (the community marketplace at arcboost-marketplace.vercel.app hands out one per Boost): a folder with `manifest.json`, `content.js`, `styles.css` and `boost.config.json`. Import… takes the zip, or the folder's `manifest.json`; a zip the user downloads opens the sheet when it holds one, and any other zip says nothing. The manifest's one `matches` list becomes the sites, read like a userscript's `@match` (`<all_urls>` is every site); one with `exclude_matches` or globs, or several content scripts for different sites, isn't taken. The styles are the Bend's styles, the scripts its script, `run_at` its moment; the name comes from `boost.config.json`. The zip is read by `features/zip-files.ts` (stored and deflated entries, at most 100 files and the size a file may have, the size of each entry checked while it is inflated). Copy-paste kits (the Arc Boost Kit) are CSS and JavaScript to paste into the Code tab, which already works.
- **What a script can do, from a quick read** (2026-11-30, `src/shared/bend-scan.ts`). The review sheet and the Script view list what a script's text shows it can do: send what it reads to other sites (`fetch`, `XMLHttpRequest`, `WebSocket`, `sendBeacon`, setting a `src`…, with the hosts it names), read what is typed, read the site's cookies or saved data, use the clipboard, take you to another page, and run code it builds or fetches (`eval`, `atob`, escaped strings…). With nothing found it says so, and both places say a quick read can miss what a script hides: it is a pointer to what to read, not a verdict, and it changes nothing about the script arriving off.
- macOS knows `.bend` as YARC's (`electron-builder.yml`). Windows doesn't yet: its file types go through the installer script, which wasn't touched.

A Bend can never:

- run on `yarc://` pages, extension pages, DevTools or the extension store;
- switch its own script on: not from a file, a link, an import or sync;
- reach YARC or extension APIs: a script gets the page and nothing more;
- load from the network through its CSS: remote `url()` and `@import` are taken out of a shared Bend unless the user allows named hosts for it (**decided by the build:** an address on the page's own site stays, since that site already knows what the user sees there; the editor's Styles view lists the hosts a shared Bend asks for, each with Allow. Every string that names another host is taken out too, wherever it stands: one kept in a custom property becomes an address the moment `image-set(var(--x))` uses it, and following every way a string can travel would be a CSS engine of its own. A shared Bend that shows such an address as text, in `content`, shows nothing there until the host is allowed);
- run in Incognito unless that is turned on for that Bend (decided 2026-11-29; the incognito controller reads the main library and writes nothing);
- arrive through an account, because there are none.

**Decided 2026-11-29: Bends sync, like spaces, pinned tabs, favorites and history.** They ride in the encrypted sidebar map (`src/main/sync/sidebar-map.ts`, `docs/history-sync.md`), so every way of syncing YARC has carries them, with no YARC server.

- **One record per Bend,** `bend/<id>`, holding the whole Bend: sites, conditions, look, zaps, styles, script. Last writer wins per Bend; a deleted Bend leaves a tombstone so it doesn't come back from another computer.
- **Under the setting that syncs spaces** (`syncSpaces`). No separate switch.
- **Spaces follow their link.** `when.spaces` names spaces by their sync key, so "This Space" means the linked space on the other computer. A Bend for a space that isn't linked there waits until it is.
- **What stays on each computer:** whether a script runs here (a script arrives off, section 4), version history, and zap counts.
- **Decided by the build: the switch is for the script as it read when it was turned on, and for where it could run then.** It is kept as a fingerprint of the script, when it runs, the Bend's sites and its conditions. A change to any of those that comes through sync, a file or going back to an earlier version no longer matches: the script is off again and the yes is thrown away, so it doesn't come back if the old script ever does. A change made on this computer, in YARC's editor or in the user's own, takes the yes with it.
- **Decided by the build: a deleted Bend is written as `{ gone: true }`, not as the `null` every other deletion is.** A YARC from before Bends finds no Bends of its own and writes `null` over their records as if it had deleted them; a YARC that knows Bends reads that as nothing, keeps its Bend and writes it back. While such an older YARC is in the sync the two keep overwriting each other, and no Bend is lost.
- **Fonts** arrive by name with their fallbacks, so a Bend made on a Mac shows its nearest font on Windows or Linux.
- **Incognito never syncs,** as today.
- `EXPOSURE.sidebar` in `src/shared/sync.ts` gains a line saying what this exposes: the sites a user has Bends for, and their styles and scripts.

---

## 7. Name

**Decided 2026-11-29: Bends.** YARC doesn't reuse Arc's product names. The name carries a hint of the sea without leaning on it: to a sailor a bend is the knot that ties two ropes together (a sheet bend, a carrick bend), which is what a Bend does to a site and your changes.

| Name | For | Against |
|---|---|---|
| **Bends** | A bend is an arc and a sailor's knot; verb and noun ("Bend This Site"); B for Boost; nobody else uses it | Needs one sentence the first time |
| Remixes | Says "your version of someone else's work"; fits sharing and forking | A well-known web framework has the name |
| Tweaks | Plain | A tweak is one small change, and a Bend holds many |
| Layers | True to how they stack | Reads as a CSS or drawing term |

---

## 8. Plan

Sizes are rough guesses.

**Done 2026-11-30: phases 0 to 3, see section 10.**

- **Phase 0, before 2026-12-22 (about a week).** The importer; the runtime for zaps, CSS, font, case, size and appearance; a list with switches in the Library. No editor. It comes first because a copy that is missing a Boost can only be refreshed while Arc still runs.
- **Phase 1 (two to three weeks).** The editor's Look, Zap and Code for styles; the address-field button and popover; command bar entries; the wash. Spotlight card and What's New board.
- **Phase 2 (about two weeks).** Sandboxed scripts and the tests for their four walls, the console, self-pausing; When; sync.
- **Phase 3 (about two weeks).** `.bend` files, the review sheet, the other formats, your own editor, history.
- **Later.** Restyle a picked element without CSS; edit a site's own colour variables instead of washing over them; a community list kept as a public repository.

---

## 9. Open questions for the maintainer

None from the design. The name, colour, Arc's server, Incognito, Spaces and scripts were decided on 2026-11-29 and are recorded in their sections. The build's own choices are the **Decided by the build** lines; any of them can be reopened.

---

## 10. What is built, and how it was tested (2026-11-30)

All four phases of section 8, in one pull request.

| Part | Where |
|---|---|
| The format, its check, site matching, a Bend as CSS | `src/shared/bends.ts`, `bend-wash.ts` (the colour matrix), `bend-network.ts` (taking remote loads out), `bend-formats.ts` (files) |
| Arc's Boosts | `src/main/importers/arc-boosts.ts` (the reader), `boost-to-bend.ts` (the mapping) |
| The files | `src/main/core/bend-store.ts` |
| Reaching a page | `src/main/core/page-bends.ts`, `src/preload/bends.ts`, `PAGE_IPC.bends…`, `emulateColorScheme` in `core/page-devtools.ts`, `zapTargetAt` in `core/page-scripts.ts` |
| The library | `src/main/features/bends.ts`, with `bend-screens.ts`, `bend-files.ts` and `bend-boosts.ts` |
| Sync | `bend/<id>` in `src/main/sync/sidebar-map.ts`, taken in by `Bends.takeSynced` |
| The screens | `src/renderer/src/panels/Bend*.tsx`, `bend-controls.tsx`, `BendsPopover.tsx`, `LibraryBends.tsx`, `bends.css` and `bend-*.css`; the button in `Sidebar.tsx` |
| What's New | spotlight `bends`, board `src/main/features/boards/bends.json` |

**Tested by `pnpm test`:** the format and its check, selectors that can't break out of a rule, matching, the stylesheet, the wash and its inverse, remote loads hidden behind escapes, capitals and backslashes, the file formats, the store (files, versions, what stays local), the reader on synthetic LevelDB bytes (damaged files, deletions, newest write wins), the Boost mapping, sync of Bends (newest writer, tombstones), and the architecture rule that only YARC's fixed scripts, ad blocking's scriptlets and a Bend's own script reach a page.

**Tested in the built app by `pnpm test:e2e`** (`bends.spec.ts`, `bend-walls.spec.ts`, `bends-sync.spec.ts`): Boosts read from a synthetic copy of Arc's cache through the sheet; a page bent before it paints (zap, styles, font, case, size, forced dark, colours); switching a Bend off and on without a reload; making a Bend from the command, editing its look, picking a zap on the page, typing styles; the popover, holding to see the original, reloading without Bends; a lost zap and Pick Again; the command bar by the word "boost"; a script that arrives off, is turned on in the editor, runs and reports to its console; a script that changed elsewhere being off again; a script pausing after three failed loads; the When tab; the four walls, and that nothing of a Bend reaches a frame inside a page; two profile folders syncing a Bend with its script off on the second, and its deletion; sharing as a file, the review sheet with every site it names, a `.bend` file the user downloads and one a page downloads by itself, a file for a whole top-level domain being refused, allowing a host, the other three formats, a save from another editor, versions, and removal.

**Looked at:** each screen once, in the built app on macOS, light appearance, with made-up data; and the What's New board.

**Tried on a Mac with Arc's real data:** the reader finds the 6 Boosts in Arc's copy; 5 hold something and became Bends (colours on four, a font on two, zaps, styles, a letter case and a text size; none has a script). Two of their sites loaded and showed their colours, one of them its forced appearance. The other three sites didn't load at their bare address in a profile without logins, so on real sites their font, case, size and zaps were not seen; those are what the e2e tests cover.

**Not verified:**
- Anything on Windows or Linux: the fallback fonts, the editor, a `.bend` file opened from outside the app.
- A `.bend` file double-clicked in Finder (needs a packaged build), and the forced appearance coming back after DevTools closes.
- How close imported colours are to Arc's: nothing compared them side by side.
- Dark appearance of the screens, and the editor with a real mouse (dragging the order, the colour wells).
- What a very long washed page or many scripted Bends cost.
- The `--arc-palette-…` names: written from what Arc's themes were known to expose, never checked against a Boost that uses them.

**Left out:**
- Moving the editor into its own split pane. The panel floats and widens for code; a pane of its own needs a kind of pane that isn't a tab, which split view doesn't have.
- "Inside embedded frames too": see section 4. It needs a way to reach a frame that doesn't turn on preloads in every frame.
- `.bend` as a registered file type on Windows (see section 6).
- Reading Boosts that Arc has written but its server hasn't confirmed yet: the cache seen had none, and the reader ignores those tables.
- Restyling a picked element without CSS, editing a site's own colour variables, and a community list: the plan's "Later".

**Seen while testing:** right after an action, a state update to the screens can arrive late while Playwright questions the main process without pause; the tests wait for the screen itself first. It didn't happen with real clicks and no such questioning.

## AI apps

AI apps make and change Bends over MCP (`docs/agents.md`): `inspect` gives them the zap picker's selectors and the element's ancestors with what each paints, so a zap or a style names the real element instead of a guess; `write_bend` saves it, its script off until the user turns it on.
