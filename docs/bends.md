# Bends: restyle and rewire any site (design, nothing built)

**Status, 2026-11-29.** Design only. The screens are drawn on a design canvas (Look, Zap, Code and When in the editor, the address-field popover, the Library list, the Arc import sheet, the shared-Bend review sheet). Arc's side was worked out from Arc 1.174.2 on a Mac: its app bundle and the copy of Boosts it keeps on disk. Not verified: anything marked "to prove" below.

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
- **`script.on`** says the author means the script to run. Whether it runs on this computer is kept outside the Bend, per computer (section 6).
- **`from`** remembers the Boost a Bend was imported from, so importing twice updates it, and keeps Arc's wheel numbers so a better colour conversion can be applied later.

**On disk:** a folder per Bend under YARC's data folder: `Bends/<id>/bend.json`, `style.css`, `script.js`, written by `core/` with `writeFileAtomic`. Ordinary files, so "Open in your editor" edits them in place and YARC applies each save. The last 20 saved versions are kept beside them.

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

The wheel (`_0`): `primaryHueDegrees`, `primarySaturation` (0 to 1), `secondaryHueOffset` (degrees, 45 by default), `invertLightness`, optional `baseAppearance` (`{ "dark": {} }` or `{ "light": {} }`), optional `advancedSettings` (`lightnessShift`, `preservedLightness`, `preservedSaturation`).

**The importer** is `src/main/importers/arc-boosts.ts`: a reader for that database in YARC's own code (LevelDB tables and log, snappy, the protobuf wire format), about 200 lines and no dependency. It only reads; Arc can be open or closed. It joins `importArc` in `src/main/importers/index.ts`, with its own row in the tour's import choices and in Settings.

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
| pre-2023 extension Boosts | none | paste the two files into a new Bend | by hand |

**Colour is the one thing redrawn.** Arc's formula from wheel to matrix is inside its app. **Decided 2026-11-29: close is enough.** `look.wash` maps main to the primary hue and saturation, second to the hue plus the offset and `flip` to `invertLightness`, and the import sheet says colours come close. Arc's numbers stay in `from.wheel` in case a closer conversion is ever wanted.

**Fonts on other systems.** Each of Arc's 20 fonts gets a fallback list (Helvetica Neue → Arial; DIN Alternate → Bahnschrift; Charter → Cambria, Georgia; Palatino → Palatino Linotype; Chalkboard → Comic Sans MS; and so on), to be checked on real Windows and Linux machines.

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

**The wash** is an SVG `feColorMatrix` filter on the page's root element. With `sparePhotos`, `img`, `video`, `picture` and `canvas` get the inverse matrix, which brings them back to their own colours.

**The font rule** follows Arc's (every element except icons) for imported Bends.

**Tiers.**

| File | Tier | Does |
|---|---|---|
| `src/shared/bends.ts` | shared | types, checking a file, site matching, a Bend to CSS; unit-tested |
| `src/main/features/bends.ts` | open | the library, the index, what the editor and commands do |
| `src/renderer/src/panels/BendEditor.tsx`, `BendsPopover.tsx`, Library tab | renderer | the screens |
| `src/main/core/bend-store.ts` | sensitive | the files, atomic writes, watching for outside edits |
| `src/main/core/page-bends.ts` | sensitive | the one place a Bend's CSS and script reach a page; checks the asking frame and its address |
| `src/preload/bends.ts`, `PAGE_IPC.bends` | sensitive | one question per frame, insert, run |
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

**To prove:** how many Boost scripts need the site's own variables; what a world per Bend costs when several Bends have scripts; what a full-page filter costs on long pages; that the forced colour scheme survives the user opening DevTools; what one question per frame costs on pages with many frames; whether Chromium 156 accepts the filter as a `data:` URL or needs an `<svg>` in the page.

---

## 5. The screens

Drawn on the design canvas; tokens from `src/renderer/src/tokens.css`, nothing new but three icons (bend, bolt, code) for `icons.tsx`. The bend icon is a knot at its plainest: one line with a single loop in it.

- **Address field.** A Bend button after the shield, `--accent` when a Bend is on, with a `--warning` dot when one needs attention. It opens a popover built like the extensions popover: this site's Bends with switches, Hold to See the Original, Reload Without Bends, New Bend for This Site, All Bends….
- **The editor** is a 320-wide panel floating over the page card at its right edge, so the page stays in view and can be clicked. Four tabs:
  - **Look:** appearance (the site's own, light, dark); two colours and an amount; Leave photos and video alone; Flip light and dark; brightness; contrast; font, size, case.
  - **Zap:** pick on the page (scroll takes in more or less, as Capture does); the chip at the element offers Zap, Zap all like this, Blur, Restyle…; the list shows each zap's count here and its mode, and Pick Again for one that is lost.
  - **Code:** Styles and Script, Pick a Selector, Open in Your Editor; for a script, when it runs, that it lives in its own sandbox, the switch for this computer, and its console. The panel widens to 560 and can move into its own split pane.
  - **When:** sites, Spaces, light or dark, frames, Incognito, order on this page.
- **Library › Bends.** Search, pills (All, This Space, Runs code, From Arc, Needs attention), tall rows with a switch each, Import… and New Bend.
- **Bring Boosts from Arc.** What was found, what each holds, three plain notes (colours are close, fonts fall back, the copy can be incomplete), and All Spaces or This Space.
- **Add this Bend?** What it does in plain words, that its styles load nothing from the network, that a script arrives off, and This Space or All Spaces.
- **Command bar.** "Bend This Site", "Zap Something", "All Bends", "Reload Without Bends"; typing "boost" finds them.

---

## 6. Sharing and safety

**Decided 2026-11-29: no servers, files only.** A `.bend` file is the JSON above with the styles and script inside. The user sends it however they like. YARC fetches nothing itself: opening a `.bend` file, or downloading one from a page like any other file, brings up the review sheet. Spaces, per-computer switches, history and `from` stay out of a shared file; unknown keys are dropped on the way in.

**Other formats in and out:** `.user.css`, `.user.js` and `site##selector` hiding rules, so nothing made here is stuck here.

A Bend can never:

- run on `yarc://` pages, extension pages, DevTools or the extension store;
- switch its own script on: not from a file, a link, an import or sync;
- reach YARC or extension APIs: a script gets the page and nothing more;
- load from the network through its CSS: remote `url()` and `@import` are taken out of a shared Bend unless the user allows named hosts for it;
- run in Incognito unless that is turned on for that Bend (decided 2026-11-29; the incognito controller reads the main library and writes nothing);
- arrive through an account, because there are none.

**Decided 2026-11-29: Bends sync, like spaces, pinned tabs, favorites and history.** They ride in the encrypted sidebar map (`src/main/sync/sidebar-map.ts`, `docs/history-sync.md`), so every way of syncing YARC has carries them, with no YARC server.

- **One record per Bend,** `bend/<id>`, holding the whole Bend: sites, conditions, look, zaps, styles, script. Last writer wins per Bend; a deleted Bend leaves a tombstone so it doesn't come back from another computer.
- **Under the setting that syncs spaces** (`syncSpaces`). No separate switch.
- **Spaces follow their link.** `when.spaces` names spaces by their sync key, so "This Space" means the linked space on the other computer. A Bend for a space that isn't linked there waits until it is.
- **What stays on each computer:** whether a script runs here (a script arrives off, section 4), version history, and zap counts.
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

- **Phase 0, before 2026-12-22 (about a week).** The importer; the runtime for zaps, CSS, font, case, size and appearance; a list with switches in the Library. No editor. It comes first because a copy that is missing a Boost can only be refreshed while Arc still runs.
- **Phase 1 (two to three weeks).** The editor's Look, Zap and Code for styles; the address-field button and popover; command bar entries; the wash. Spotlight card and What's New board.
- **Phase 2 (about two weeks).** Sandboxed scripts and the tests for their four walls, the console, self-pausing; When; sync.
- **Phase 3 (about two weeks).** `.bend` files, the review sheet, the other formats, your own editor, history.
- **Later.** Restyle a picked element without CSS; edit a site's own colour variables instead of washing over them; a community list kept as a public repository.

---

## 9. Open questions for the maintainer

None. The name, colour, Arc's server, Incognito, Spaces and scripts were decided on 2026-11-29 and are recorded in their sections.
