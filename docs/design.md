# YARC's design

What YARC looks like and where each part of that look lives in the code. Values are as of 2026-11-29; when they change, the CSS is right and this file is behind.

YARC's look is designed here. It is not measured or traced from another app.

## Principles

1. **The space colours the window.** One colour per space, optionally a second for a gradient. Backgrounds, the accent and folder icons are mixed from it in CSS.
2. **The page is a card.** Web content sits 8px in from the window edge with 8px corners (`PAD` in `src/main/core/window.ts`, `setBorderRadius(8)` in `src/main/core/tab.ts`).
3. **The sidebar is the browser.** No tab strip, no toolbar above the page.
4. **Panels float, then leave.** They are drawn in a transparent overlay view that is attached only while something is open.
5. **macOS first.** Vibrancy and inset traffic lights on the Mac; a solid gradient on Windows and Linux, where the 32px strip Windows' own buttons sit in is the toolbar (`toolbar.tsx`): the menu and sidebar toggle over the sidebar, back, forward, reload and Start Page where the page starts (beside the toggle when the sidebar is hidden), and the address centred over the page. The sidebar there starts below it, with favorites. The setting "Address in the sidebar" drops the strip for the Mac's layout: the top bar (with the menu) and the address atop the sidebar, and a title bar YARC draws, which drops down over the top of the page, never the sidebar, once the pointer reaches the window's top edge there: it drags the window and has the page's title, a lock and minimize, maximize and close (`title-bar.tsx`, in the `title-bar` overlay). Locked, it stays in the window and the page starts below it; a sidebar on the right does too, so the window's buttons have the corner to themselves (`titleBarInsets`, `src/shared/sidebar-geometry.ts`).

## Colour

Tokens are CSS custom properties in `src/renderer/src/tokens.css`: light on `:root`, dark on `:root[data-appearance='dark']`. `base.css`, `canvas.css` and `float.css` import it, so every page has the same tokens.

`useSpaceTheme` (`src/renderer/src/api.ts`) writes the space's colours to `--space` and `--space-2`. If a Colour space has its own appearance, `applyAppearance` uses it for `data-appearance`. Otherwise it follows the browser theme (Light, Dark or System).

In incognito, the automatic choice is **Match YARC**. It follows the main browser's theme, including changes while the window is open. It follows the computer when the main browser uses System. Choosing Light or Dark in incognito leaves the main browser alone.

| Token | Light | Dark |
|---|---|---|
| `--bg` | space 26% into `#f4f2fb` | space 22% into `#1b1a20` |
| `--bg-2` | space-2 40% into `#e8e4f6` | space-2 34% into `#16151a` |
| `--accent` | space 85% with black | space 70% with white |
| `--on-accent` | text on `--accent`, from `--text-on()`: near-black once a fill's oklch lightness reaches 0.58, where it gives more contrast than white; white below. Use `--text-on()` for text on any other fill, a hovered one included | same |
| `--space-strong` | space with oklch lightness × 0.67 | same |
| `--folder` | `--space-strong` | `--accent`, with an oklch lightness of at least 0.7 so a very dark colour stays visible |
| `--text` | `#1d1b22` | `#f1eff6` |
| `--text-2` / `--text-3` | text at 74% / 66% | text at 78% / 68% |
| `--panel` | scene sky 4% into `#fdfdfe` | scene sky 20% into `#1b1b23` |
| `--panel-frame` | sky to horizon, 26% each into `#f6f5fa` | sky 38% into `#14141c` to horizon 26% into `#16161e` |
| `--panel-card` | panel 30% into white | white 5% |
| `--panel-line` | navy 9% | white 10% |
| `--panel-edge` | a white line along the top edge, 65% | 12% |
| `--line` | text 10% | white 10% |
| `--hover` / `--active` | white 38% / 88% | white 7% / 15% |
| `--field` | white 55% | white 7% |
| `--urlfield` | black 7% | black 18% |
| `--tile` | white 10% | white 7% |
| `--scrim` | scene sky 34% into near-black, at 34% | sky 20%, at 46% |

The window background is `linear-gradient(160deg, --bg, --bg-2)`. On macOS it is `linear-gradient(170deg, --vibrant-1, --vibrant-2)` over native vibrancy. Both carry a noise layer at 22%.

Red words and icons are `--danger-text` (`#c92a2a`, dark `#ff8a80`); `--danger` is for fills with white on them.

The same in light and dark: `--danger` `#d33`, `--warning` `#d97706`, `--success` `#30a46c`, `--disabled-opacity` 0.4, `--float` / `--float-hover` / `--float-text` for dark round controls (Peek buttons, the notice), `--on-dark` / `-2` / `-3` (white at 85 / 55 / 42%), `--on-dark-line`, `--on-dark-hover`, `--on-dark-fill` and `--on-dark-press` for what sits on an always-dark bar (the Little Window, the selected command bar result, the floating player), `--little-bar` `#0d0b18` for the Little Window's bar, `--extension-tile` (grey) and `--shadow-badge` for an extension with no icon and its badge, `--ink-on-white` for an icon on a white tile in either appearance, and `--white` / `--black` for text on a coloured fill, knobs and mixing.

The palette offered for a space is `SPACE_PALETTE` in `src/shared/colors.ts`: Violet `#7c6cf2` (default), Rose `#e0607e`, Sky `#3fa7d6`, Green `#3dbb8a`, Amber `#f2a541`, Orchid `#c06cf2`, Blue `#5b7bd6`, Gray `#8a8a8a`, plus any colour from the HSV picker. The name is the swatch's tooltip and what a screen reader says.

Three surfaces keep their own colours:

- Settings adds `--set-*` tokens for its controls (`panels/settings.css`); the Library uses them too.
- The permission prompt follows its window’s light or dark appearance and uses neutral `--perm-*` greys (`prompt.css`).
- A canvas has the shared tokens but colours itself with its own (`--canvas-accent` `#6d5dfc`, dark `#8b7eff`, `--canvas-line`, `--canvas-hover`) and has its own light/dark switch (`canvas.css`).

## Type

`--font` is `-apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI', Inter, system-ui, sans-serif`, at a 13px base.

YARC ships Space Grotesk locally from `src/renderer/src/fonts/` (the 700 face from `src/renderer/public/fonts/`, where the reader finds it too) under the SIL Open Font License (see `NOTICE`). The welcome and practice tour use its variable weights (`--font-welcome`). The welcome wordmark starts with the Y logo. Question cards and error pages use the 700 face (`--font-display`). The rest of the interface uses the system font.

| Token | Size / weight | Used for |
|---|---|---|
| `--type-7xl` | up to 116 / 700, `--font-welcome` | "Hello." |
| `--type-6xl` | up to 84 / 700, `--font-welcome` | "All aboard." |
| `--type-5xl` | up to 60 / 700, `--font-welcome` | "Changing ships?" |
| `--type-wordmark` | up to 44 / 700, `--font-welcome` | The wordmark |
| `--type-4xl` | 26 / 700 | About title, a page that didn't load (`--font-display`) |
| `--type-title` | 22 | Welcome and What's New card titles |
| `--type-3xl` | 20 | Command bar input, Settings section title |
| `--type-2xl` | 16 / 600 | Sheet header, Settings rail title, emoji in the space editor |
| `--type-xl` | 15 / 500 | Command bar result, permission prompt |
| `--type-lg` | 14 | Sidebar tab row |
| `--type-md` | 13 | Base: space name, pane bar, notices |
| `--type-sm` | 12 | Secondary lines, pills, small buttons |
| `--type-xs` | 11 / 600 | Eyebrows, key caps, result hints |
| `--type-2xs` | 10 | Letter tile |
| `--type-3xs` | 9 | Extension badge |

Sizes are whole pixels and weights are 400, 500, 600 or 700, which every system font has.

On a canvas: title 36/700, heading 24/600, body 16/400, line height 1.25.

## Size and shape

| Thing | Value |
|---|---|
| Sidebar width | 200–480, 260 by default |
| Sidebar padding | 8 top and bottom, 10 outer side, 6 inner side; 6 between sections (`src/shared/sidebar-geometry.ts`, read by both the CSS and the main process) |
| Top bar, pane bar, Windows toolbar | 32 |
| Address field | 36, radius 10 |
| Tab row | 40, radius 10, 2 between rows |
| Favorite tile | 48 tall, at least 64 wide, radius 10. In a short window the favorites scroll in their own place, down to one row, before the list gets less than 126 (three rows) |
| Bottom bar | 34 |
| Icon button | 28, radius 7 |
| Command bar | 766 wide; field 64, result 50. In a short window only the list gives way, and Worth Knowing hides once four rows no longer fit |
| Sheet | 760 wide, 8vh from the top, at most 84vh |
| Settings and Library | 840 × 620, at most 84vh; rail 212. A fixed size, so in the middle, lifted by 4vh like the question card, not hung from the top |
| Split panes | 6 apart, at most 4. In a narrow pane its bar first drops Copy URL, then the site |
| Find bar | 380 × 60, 12 from the top right of the page it searches; in a narrow pane as wide as fits |
| Little Window bar | 47 |

| Token | Radius | Used for |
|---|---|---|
| `--radius-3xs` | 2 | Badges, progress bars, drop lines, split handle |
| `--radius-2xs` | 3 | Favicon, tour dot |
| `--radius-xs` | 4 | Letter tile, key cap, rename field, small code |
| `--radius-sm` | 7 | Icon button |
| `--radius-md` | 8 | Page card, buttons, fields |
| `--radius-lg` | 10 | Rows and tiles |
| `--radius-xl` | 12 | Popovers |
| `--radius-2xl` | 14 | Permission prompt |
| `--radius-3xl` | 16 | Panel, question, compact welcome card, tour card |
| `--radius-pill` | 999 | Pills |

Settings and Library cards use `--radius-xl`; a switch and the notice are pills.

Spacing (padding, margin, gap) is `--spacing-4xs` to `--spacing-9xl`: 1, 2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 28, 32, 40, 48, 64. A value between two steps takes the smaller. A length that is geometry rather than spacing gets a custom property named for what it is, beside its use: `--traffic-lights-room` (70, the Little Window 83), `--grip` and `--thumb` (a negative margin is `calc(var(--thumb) / -2)`), `--empty-drop`, `--welcome-top`, `--lift-above-middle` (8vh of bottom padding on the question's backdrop, so the centred card sits 4vh above the middle). A negative step is `calc(-1 * var(--spacing-xs))`.

Shadows: `--active-shadow` for a selected row or tab, `--shadow-lg` for every floating panel, `--agent-edge` for the ring around a page an AI app works in or a site is being shown, `--shadow-toast` for a toast, `--shadow-sm` for pills and media cards, `--shadow-md` for things lifted off the page (Peek buttons, split drop zones, the boards button), `--shadow-knob` for a switch or slider knob, `--shadow-art` (a `filter`) for an illustration, `--text-shadow` for text on a picture. `--edge` / `--edge-strong` are the thin dark rings around a swatch or knob.

## The Sea

An animated sea behind the start page and any space whose background is Sea (`src/renderer/src/sea/`). Its shape is `src/shared/sea.ts`; its colours are `--sea-*` tokens.

- **Six times of day**: `night` (deep blue, stars), `dawn` (violet into peach, faint stars), `sunrise` (a large pale sun), `day` (pale blue, a small bright sun), `sunset` (orange at the horizon) and `dusk` (dawn's evening twin, pinker). Each has `--sea-<time>-sky-1` (top) to `-sky-4` (horizon), `-disc` and `-glow` for the sun, and `-wave-1` (back) to `-wave-4` (front). Stars are `--sea-star`. The crescent is cut like the Day cycle icon's. Stills use `--gold` with `--sea-moon-glow`.
- **Following the clock.** The start page's sea and a space's sea are drawn for this minute (`seaAt`): the colours are two neighbouring times mixed in CSS in Oklab, the sun rises on the left, crosses the sky getting smaller and sets on the right, and the moon takes the same path while the sun is under. Sunrise and sunset are 07:00 and 19:00, or with *Follow the sun where I am* (Edit Space, `Settings.seaFollowsSun`) the real times for the main city of the computer's time zone (`src/shared/sun.ts`, `zone-places.ts`): worked out on the computer, no location asked for. Fixed illustrations use one of three seas (`stillSea`), and under `YARC_TEST` the hour is fixed (`STILL_HOUR`, or `YARC_SEA_HOUR`).
- **The North Star** `--sea-north-star-glow` is a four-pointed star that never moves, first out at dusk and last to fade at dawn. The Big Dipper's seven stars point at it and the Little Dipper's handle ends in it, placed as in the real sky, in pixels from it so their shapes keep in any window. Only the sea that follows the clock has them.
- **Reflections.** Each minute the glow and the glints in `assets/sea/glints.svg` follow the sun or moon. They fade at the handover, with the horizon at 59% of the scene. The sun grades from `--sea-sun-peak` to the hour’s disc colour. The crescent uses `--sea-moon-fill`. As the stars come out, the reflection and both halos (`--sea-halo-inner` and `--sea-halo-outer`) take on `--sea-moon-light`. Only waves tinted with a space colour have a gradient and a lit edge. A Colour space keeps the hour’s four flat wave colours.
- **Keeping the light in place.** The sky and waves span the window by default. The constellations, disc and reflection stay beside the sidebar on either side. The sun and its reflection stay aligned when a tab opens or closes. The sun spans 84–130px and the moon 62px, leaving room for search. Polaris is 15px, the Big Dipper 2.7px per star and the Little Dipper 2px. The constellations scale down together in narrow windows. The Sea clock preview shares this geometry.
- **Four waves**, each a sine path twice the box's width that slides left by half and loops: 38, 26, 18 and 12 seconds, back to front. Only `transform` animates; there is no blur over the waves.
- **In step everywhere.** A wave's `animation-delay` is minus the time since the start of its loop (`wavePhase`), so the overlay and the window show the same sea.
- **Moving only when seen.** Waves and stars run only with `data-moving` on `.sea` (the sea shows in the active tab of the focused window); otherwise they are paused. Reduce Motion stops them.
- **Gold** `--gold` `#ffbe32`, the gold of the icon's moon, is the moon and the welcome's first button.
- **A space's background** is Colour, Sea, Harbour or Gallery (`Space.background`, the space editor). A new install's first space starts on Harbour; new and imported spaces keep their colour. Only Colour shows Appearance in the editor. A saved override takes effect again when switching back to Colour (`appearanceOf` in `src/shared/sea.ts`). In Sea, its colour is the Sea's (and the accent): the waves are it mixed toward `--white` and `--black`. Its second colour is the Sky's top, mixed toward white; the horizon keeps the hour's own colours, and without a second colour so does the whole sky. The colour is the hue and the hour the lightness: both sink toward `--sea-deep` and the hour's sky as it gets dark (`dark` in `LOOKS`), the sky a little faster than the water.
- **Harbour.** Captain stays on the pier, watching the boats leave and return. The crescent moves across the sky while the North Star and both Dippers stay fixed. The sun sets behind the hills. Harbour shares Sea’s sunrise and sunset and keeps the space’s accent. The editable SVG layers live in `src/renderer/public/harbour/`.
- **Harbour motion.** Only the start page animates the boats, glints (`--duration-glint`) and gulls (`--duration-flight`). Motion pauses on battery, in the background, behind panels and with Reduce Motion. The clock keeps the light up to date.
- **New Year's fireworks** (`Fireworks.tsx`, `fireworks-show.ts`). In the dark from New Year's Eve to the last night of January (`fireworksAt` in `src/shared/sea.ts`), one rocket goes up over Sea and Harbour every 9 seconds, and from the evening of 3 January about one a minute (`FireworksPace`). None is a perfect circle: willows, branches, triple bursts and ragged shells, each drawn from its turn's number, so every window shows the same one. Each mixes `--firework-rose`, `-coral`, `-mint`, `-azure` and `-violet` with `--gold` and `--sea-star`, and lies mirrored on the water in broken glints. They only show where the scene moves, so never on battery in Harbour, with Reduce Motion or in an incognito window.
- **Favicons on light spaces** get `--favicon-edge`, a half-pixel dark halo: pages follow the system's appearance, so with macOS in dark mode a site like GitHub serves a white favicon that vanishes on a light tile.
- **Frost.** By default Sea, Harbour and Gallery extend under the sidebar and toolbar. Both use `--landscape-frost` at 80% opacity, white-lilac in Light and deep blue in Dark. The browser theme sets the frost even when the picture shows a different time of day. The faintest labels use `--text-2` and hovering the address field uses `--hover` to keep the text readable. With a tab open, `.page-frost` covers the rest of the window. It lifts on Start. A sidebar revealed over a page puts the frost over `--panel`.
- **Solid frame for landscapes.** Turn this on in Settings → General → Appearance (`Settings.solidLandscapeFrame`) to give the toolbar, sidebar and frame around the page one opaque gradient from `--landscape-start` through `--landscape-middle` to `--landscape-end`. The violet glow at `--landscape-top` fades to charcoal in Dark. Light adds a hint of blue at `--landscape-bottom`. On Start the picture fills the inside of that frame, so opening a page leaves the edges unchanged. Pinning the sidebar resizes the scene immediately. Revealing it at the edge leaves the scene in place and puts the same gradient behind the list.
- **The start surface** (`StartSurface.tsx`) shows the search field in the command bar’s exact position when no tab is open. It draws its own sea only on a Colour background. Explore YARC sits in the bottom right. It opens tips and links on request and closes on Escape or a click outside. The × hides the invitation across restarts (`Settings.startSurfaceHidden`).
- **An incognito window's start surface** is the harbour at night whatever the clock says (`INCOGNITO_HOUR`), without motion, and says in place of the tips what is forgotten, kept and still visible (`IncognitoNote.tsx`). Every line there has to be true: change it with what incognito does.

## Gallery backgrounds

- **Gallery.** Gallery joins Colour, Sea and Harbour in Edit Space. The five coasts and their thumbnails ship in `src/renderer/public/gallery/`. Pick one to keep it or turn on Shuffle daily. Each round visits every coast once, changing at 06:00 local time with the existing minute clock. Changing the picture leaves the browser appearance alone. Picking a coast stops the shuffle. Cancel restores the previous background.
- **Artwork and licence.** Diego Lerma generated Seto (Japan), Nordland (Norway), Amalfi (Italy), Vík (Iceland) and Luz (Mexico) specifically for YARC with OpenAI ImageGen. The five illustrations and their thumbnails are offered under the same licence as YARC, GPL-3.0-or-later. This does not apply to personal photos.
- **Personal pictures.** Outside incognito, choose a JPEG, PNG or WebP up to 25 MB and 32 megapixels. Save writes a WebP copy (at most 3840 pixels along the longer edge) to the UI origin’s private storage. Moving the original is fine. Space sync carries the built-in coast or shuffle choice. A personal picture and its local key stay on this device. Choosing a local photo leaves the other computer’s coast or shuffle intact. A new Gallery with neither defaults to Japan. Saving a replacement or deleting a space removes its copy once no space uses it. When a space still has a local photo, startup removes unused copies older than a day. An empty profile may be recovering from a damaged state file, so it leaves photos alone.
- **Space editor.** Landscape previews show the actual artwork. The solid outline marks a fixed coast and the dashed one marks today's coast.

## The welcome

A new profile opens on the full-window Harbour (`panels/Onboarding.tsx`, `onboarding.css`). Three stills use the same local artwork as the start page. The light changes as you advance, without a running clock. Three dots track your progress.

- **Start Fresh.** The first Personal space opens on Harbour. Existing choices stay as they are.
- **Hello.** At night the Captain sits beside the lantern. The crescent and North Star frame the greeting. The gold Let’s Go button sits below it. Its height drops from 48px to 32px in short or narrow windows.
- **Changing ships?** At dawn you can select browser profiles or start fresh. If the scan finds none, Start Fresh is the only action. The Arc note changes on 22 December 2026 (`arcLine`).
- **All aboard.** At sunrise the Captain watches the boats leave. The summary uses the actual import counts (`importedLine`). After an Arc import, “What stayed in Arc” includes expandable password instructions. Making YARC the default browser is optional. The navy Show Me Around button leads to the tour. Skip the Tour opens the first space directly.

`--welcome-zenith`, `--welcome-sky` and `--welcome-horizon` deepen the sky behind the greeting. Night and dawn use `--sea-light-text`. The sunrise uses `--sea-night-sky-1` on a `--welcome-morning` glow. Native window buttons follow the sky, then return to the space’s appearance. The wordmark uses `panels/wordmark-y.svg` with a white outline.

The cards (`onboarding-cards.css`) use dark glass in both appearances, with `--welcome-glass`, `--radius-welcome` (26px), `--welcome-action` and `--welcome-button-shadow`. Reduce Transparency switches the cards to `--glass-solid`. Long lists scroll inside the card. The screen can also scroll below the window controls.

Leaving, the welcome sinks below the window edge in `--duration-sink`, then the sidebar slides in (`slide-in`), hidden until then. With Reduce Motion the welcome fades out instead.

## The practice tour

Show Me Around and Take the YARC Tour open a local practice tab (`yarc://practice`, `practice.tsx`). Try Split View in Explore YARC jumps straight to the split step. The five actions work in any order. Each completed action earns a checkmark and advances the gold progress bar. Smoked glass keeps the text readable over the harbour at every hour. Small panes show just the current step and progress.

The guide (`TourCard.tsx`) stays below the checklist. It shows the user's shortcuts, Back and Skip this one, then Start Browsing when all five are done. Start Browsing returns from practice to the start page. It removes the practice tabs this tour opened, leaving existing tabs and pages you navigated to alone. The split step names “Second tab” before it loads. Dragging it into place reveals a single harbour across both panes and a tip about moving the divider. The harbour follows the clock by the minute, with no continuous animation. `--harbour-sky-limit` leaves room above the cards for the sun and moon.

## Motion

Short and eased out (`--ease`): `--duration-fade` 0.12s fades, `--duration-pop` 0.14s panel pop, `--duration-slide` 0.16s floating sidebar, `--duration-toast` 0.18s toast. `--duration-sink` 0.6s for the welcome sinking out of view, `--duration-twinkle` 4s for stars. `--duration-rise` 0.2s for the tour card rising and a progress bar, `--duration-space` 0.35s for the space colour cross-fade, `--duration-spin` 0.7s a spinner's turn, `--duration-indeterminate` 1.1s an unknown-length progress bar, and `--duration-instant` for Reduce Motion. A toast stays as long as it takes to read (`toastMs`): 2.2s for a few words, longer text longer, up to 8s, at least 6s with a button on it, and longer while the pointer is over it. Toasts are cards (`--panel`) stacked at the bottom centre of the page, at most 3, newest at the bottom; more wait their turn, and the same text again restarts its card's time. A change that can be taken back says so with Undo in `--accent` on its toast (a closed tab, a cleared Today, ad blocking turned off), not by pointing to Settings. A download that failed has Try Again there.

**Hiding and showing the sidebar** (`src/main/core/page-slide.ts`). The sidebar stands still; the pages slide over it and off it in `--duration-slide`, and the toolbar's buttons and the address go along (`.sliding`). A page is laid out anew once: at the start if it grows, at the end if it shrinks. It starts once the sidebar is drawn, so nothing white shows, and turns round from where it is when the shortcut is pressed again. The pages jump under a panel, with Reduce Motion, and when a bar stands beside them (a split, docked DevTools or side panel, an extension that debugs): the UI draws the bars and main moves the pages, never in the same frame, so on the way the two would come apart. The ring round a page goes while it slides and fades in once it has arrived. A sidebar on the right is covered and uncovered at once, because the page's left edge stays where it is. When the hidden sidebar peeks, macOS's traffic lights come once it stands still.

**Moving to another space** (`space-motion.ts`) is one short movement. What belongs to the space, its name and tabs, comes in 24px from the side you are going to while it fades in, in `--duration-slide`; the favorites come along only when the profile changes, and everything else stands still. The window's colour moves over in `--duration-space`. Frost fades with the tab list. With a solid frame the window and the floating sidebar share a gradient. Its three colours, two glows and angle are registered properties, so a Colour space can fade into a landscape and back. Scenes cross-fade in `--duration-space` (`SceneFade` in `sea/Sea.tsx`): the new one waits for its pictures, then fades in over the old one. A two-finger swipe pulls the tabs along with the fingers; past 120px the next space's come in from the other side, and one swipe goes one space. A switch starts from what is on screen, so quick ones never queue. A colour picked in the space editor still shows at once.

**Rows that come and go** (`row-motion.ts`). When a tab opens or closes, a folder folds or Today is cleared, the rows that stay slide to their new places in `--duration-slide` and new ones fade in during `--duration-fade`; a row that goes is gone at once. The list is final from the first frame for the keyboard, a screen reader and the pointer: the row under it keeps its plate and its close button in place and only its icon and title slide in, so clicking one spot closes one tab after another. A change on the way starts from what is on screen. Nothing slides in the tab list after a wheel, during a drag or a drop, or with Reduce Motion.

**Dragging to Favorites** (`favorites.tsx`, `favorites-drag.ts`). Reordering in Today and Pinned keeps every row stationary. When a profile has no favorites yet, moving a dragged tab above the tab list (or into the upper half of the compact target over the space name) opens a one-row shelf in `--duration-slide` and keeps it latched through upward overshoot within the sidebar column; any space opened during a drag stays open until the drag ends so targets underneath never jump away. Over existing favorites, tiles slide apart in `--duration-slide` to open a dashed `--accent` gap at 14% tint showing the exact landing slot (for both incoming tabs and reordered favorites), with Reduce Motion applying changes at once.

With Reduce Motion on, every page stops animating except the loading spinner, the progress bar and the welcome's fade.

## Icons

86 line icons as inline paths in `src/renderer/src/icons.tsx`: 24 unit grid, `currentColor`, round caps and joins, drawn at 16px with a 1.8 stroke by default (`more` has 3.2, so its dots weigh the same as its neighbours' lines). Only media is filled: `play`, `pause` and the small window in `pip`. A site without a favicon gets its first letter on a 16px `--accent` tile.

One icon, one meaning: `sidebar` shows and hides the sidebar, `spaces` stands for spaces, `cloud` for sync, `reload` only reloads: a page, or an unpacked extension from its folder (a 20px round button on its icon's corner in Settings → Extensions). The exception on purpose is `minus`, which also closes a pinned tab, because that only unloads it. Two icons that replace each other (`shield` and `shieldCheck`, `lock` and `unlock`) share their outline.

## States

- Hover: `--hover`. On a panel `--hover` and `--field` are the text's colour at 7% and 4%: the sidebar's white doesn't show there.
- Current row, tile or tab: `--active` plus `--active-shadow`.
- Disabled: `--disabled-opacity` (40%).
- Focused field: `--accent` border. Focused button, link, row or switch: a 2px outline in `--ring` (`--space-strong` in light, `--accent` in dark), inside rows and buttons, 2px outside a switch. Tabs, tiles and space icons in the sidebar have the same ring, only when the keyboard is on them: a click leaves the keyboard with the page.
- Drop target: 2px `--accent` line or outline; the Favorites shelf and Favorites insertion gap use a 1.5px dashed `--accent` border on `--accent` at 14%.
- Selected row in a list you type into (the command bar, Capture's Send to…): `--space-strong` with white text.
- Picking one of a few (History's devices, the share picker's Tab, Window and Entire Screen): a row of pills; the chosen one is the space's colour at 22%, `--text` / 600.
- A choice of one option (segments, pills, tiles, swatches, the icon grid) is `Choice` in `panels/Choice.tsx`, whatever its look: one Tab stop on the chosen option, the arrow keys move and choose (Up and Down go a row in a grid), Home and End jump.
- A list to choose from is a `select` with a chevron `Icon` right after it; `styles.css` then hides the platform's own arrow.
- Popover title: `--type-sm` / 600 in `--text-2`.
- High contrast (`forced-colors`): what is current, picked or on is filled with the system's `Highlight`. `src/renderer/src/accessibility.css` does it from `aria-selected`, `aria-checked` and `aria-pressed`, so a new control gets it with its state.

## Without a mouse or a screen

- The sidebar's tab lists are trees (`RovingGroup` with `role="tree"`): a screen reader hands a tree the arrow keys, and says a folder's level and whether it is open. Favorites and space icons, flat rows of tiles, are tab lists. Each is one Tab stop.
- A row's name is `spokenTab()`: its title and what its marks mean (muted, in Split View). A new mark on a row gets its words there.
- What a button in a row does is in the tab's menu as well (Mute, Stop Sharing with a site): the row's buttons are no Tab stops.
- A panel or popover is a `Dialog` (`panels/Dialog.tsx`) with an `aria-label`.

## Searching Settings

The field at the top of the rail (`panels/SettingsSearch.tsx`, `settings-search.css`) has the keyboard when Settings opens, and Find gives it back.

- **What matches.** While something is typed the pane is one card, best match first: the name with the typed words in `--accent` / 700, its explanation, its section and a chevron. The title bar says how many. The chosen row is `--accent` at 14%.
- **Rail.** A section shows how many of its settings match, as in the Library, or fades to `--disabled-opacity`.
- **Landing.** Enter opens the section with the row in the middle and the keyboard on it, at the same 14% for 1.6 seconds. The colour fades in `--duration-rise`; with Reduce motion it comes and goes at once.
- **Nothing found.** No tile: a `--type-lg` / 600 line, and under it that commands are in the command bar.
- **Small windows.** Under 760 wide the rail is 168 without icons and a row's control goes under its text when it doesn't fit beside it. In a low window the rail's list scrolls and the field stays.

## The row of spaces

The icons at the bottom of the sidebar (`space-icons.tsx`), 28 square like an icon button, each in its own colours. The current space sits on a tile (`--active`, `--active-shadow`); a space without an emoji is an 8px dot in its colour.

- **More than fit.** The row scrolls sideways without a scrollbar, also with an upright wheel, and fades over 24px on a side that has more. The current space is scrolled into view, clear of the fade. A row that scrolls keeps the swipe to itself; one that fits leaves it to switching spaces.
- **Moving a space.** Drag its icon: its place stays, dimmed to `--disabled-opacity`, and a 2px `--accent` line stands in the gap it would drop in, with none where dropping changes nothing. Move Left and Move Right in its menu do the same.

## The sidebar's list

- **It shows where you are.** Switching to a tab scrolls its row into view (at once with Reduce Motion, and when the space changes), clear of the fade. It stays put for a row under the pointer and while you drag.
- **Soft edges.** The list fades over 20px at its top or bottom, only on a side where there is more.
- **Folders.** An open folder has an open icon (`folderOpen`, `liveFolderOpen`). A closed one still shows the tab you are on and any that plays sound, one step in, also from a folder inside it. An open, empty one says “Empty. Drag tabs here.” in `--text-3`.
- **Titles** end in an ellipsis, never a fade. The tooltip gives the whole title and, on a second line, the address.
- **Renaming** happens in the row. In a split the other halves shrink to their icons meanwhile. A favorite shows no name, so its menu has no Rename….

## The Library

The Library (Archive, History, Downloads, Spaces, Bends) is built on the Settings shell: the panel carries both `settings` and `library`, so it has the `--set-*` tokens, the 840 × 620 size, the side rail and the cards. What is its own is in `panels/library.css` (classes prefixed `lib-`) and `panels/library-controls.tsx`.

- **One size.** The window is the same size for every list, like Settings. Switching lists never resizes it; a short list leaves room, a long one scrolls.
- **Rail.** `set-nav` with a 20px icon per list. A list that has a count (archived tabs, downloads, spaces) shows it (`set-nav-count`) at the right of its item in `--type-sm` `--text-3`, tabular figures. Up and Down move between lists.
- **Title bar.** `set-head`: the list's name at `--type-3xl` / 700, then, when there is something to say about what the list is of (History's profile when there are several), a `--type-md` `--text-3` caption after it. The list's one action (Clear Archive…, Clear List, New Space) is a button at the right, before Close. Only creating something is `primary`.
- **What stays, what scrolls.** The title bar and a list's own controls (`lib-head`: search, pills) stay; only the rows (`set-body`) scroll.
- **Search field.** 34 tall on `--set-input` with a `--set-input-line` border, a 16px `search` icon inside at 11px in `--text-3`. Focus is an `--accent` border and a 3px ring of `--accent` at 22%, as on a Settings select. It has the keyboard when the list opens, and Find brings it back.
- **Scope pills.** A choice that narrows a list (History's devices) is a row of pills under the field: `--radius-pill`, `--type-sm`, a `--set-input-line` border, `--text-2`. The chosen one is filled with the space’s colour at 22%, no border, `--text` / 600. The row is only there when there is something to choose: with one device there are no pills.
- **Cards.** Rows sit in a `set-card`. A list read as a timeline (History, Archive, Downloads) has one card per day under a day label (`--type-sm` / 600, `--text-2`), which sticks to the top of the rows on `--panel`; 12 between days. Spaces is one card.
- **Row** (`lib-row`). 40 tall, 14 from the card's left edge, 10 between its parts, a `--panel-line` hairline between rows inset 14. Title at 500 on one line, ending in an ellipsis; the site's host follows it in `--type-sm` `--text-3`. Hover and keyboard focus are `--text` at 4%; a row that opens something takes Tab and Enter and gets an inset focus ring.
- **Tall row** (`lib-row tall`). 56 tall for a thing with two lines (a download, a space): a 32px tile (`lib-tile`, radius `--radius-md`, the space's colour at 16% with an `--accent` icon, or the space's own colour and emoji), the name over a `--type-sm` `--text-3` line, then its button. A download's tile shows what kind of file it is; a failed one's is `--danger`. The line under a file says how big it is, its site and the time (“184 KB · ferry.test · 14:20”); its button is Open, and Show in Folder is an icon that comes with the pointer or the keyboard. A file that is gone is greyed, says “Moved or deleted” and has no button.
- **A download on its way.** A 4px bar between the name and the line under it, which says how much is there and, once the speed has settled, how long it still takes (“12 of 48 MB · 1 min left”); Pause and Cancel are buttons at the right, always there. Paused, the bar stands still in `--text-3`, the line says so (“Paused, 1.2 of 4.0 GB”) and Resume is the `primary` button, also after a restart. Failed says why (“Failed · the connection was lost”), and like a cancelled one has Try Again, which uses the same row.
- **A row's time.** In a timeline the time leads the row: 38 wide, `--type-sm`, tabular figures, `--text-3`.
- **A page without a title** is called by its address without scheme, `www.`, query and fragment; the full address is the tooltip. The host isn't repeated after it.
- **Repeats fold.** Visits in a row that read the same, on the same device (reloads, the steps of a sign-in), are one row with “3 visits” after the title. Removing it removes them all.
- **Chip** (`lib-chip`). A fact about a row that sets it apart sits at its right as a pill: `--set-input` with a `--set-input-line` border, `--type-xs` / 600, `--text-2`, at most 150 wide. History: the computer a visit was made on, with a 12px `screen` icon, only on visits from other computers and only while every device is shown; clicking it shows that device. Archive: the space a tab was closed in, with a dot in the space's colour, when there is more than one space. Spaces: “Current”, filled with the space's colour at 22%.
- **Row actions** that would be noise on every row (History's Remove) appear on hover or focus at the far right in a 26px icon button, in space the row always keeps, so nothing moves.
- **Empty.** A 48px tile (radius `--radius-2xl`, the space's colour at 16%, a 22px `--accent` line icon) 96 from the top, a `--type-xl` / 600 line in `--text` saying what is missing, and under it, when the list is simply new, one `--text-3` sentence saying what will appear here. A search without results has no sentence.
- **More rows** load when the end of the list scrolls into view. There is no button.

## A page that didn't load

When a page fails (offline, no such site, can't reach it, an unsafe certificate, a redirect loop, an error the site sent without a page, a crash, a page that hangs) the window's UI draws a card exactly where the page is (`ProblemCard` in `PageProblems.tsx`, `page-problems.css`): `--panel`, the page's 8px corners (square at the top under a split pane's bar), everything centred. A title that names the site in `--font-display` at `--type-4xl` / 700, a sentence or two of advice in `--type-xl` `--text-2`, one primary button (Try Again; Reload after a crash or a hang; Go Back or Close Tab for an unsafe certificate), at its left the riskier or lesser choice if there is one (Open Anyway, Wait), and the error code under them in `--type-xs` `--text-3`. The buttons are off while the page loads again. The words and buttons are `problemText` in `src/shared/page-problems.ts`. Peek and a Little Window draw the same card where their page is.

A card that isn't needed any more goes by itself: a page that was hanging comes back when it responds, and one that failed because the connection was gone loads when it returns, or when its tab is next selected.

## Peek and the Little Window

- **Peek's card** is drawn by the overlay behind the page: `--panel`, the page's 8px corners, light or dark with the space. Until the first page arrives it has a 24px `.spinner` in its middle. Find in Page takes a 44 tall strip at the card's top and the page moves down under it; Esc closes the find bar first, then Peek.
- **An address** (`HostName.tsx`: the top bar, the sidebar's field, a split pane's bar, the Little Window) says whose site it is before anything else. The part somebody registered (`example.co.uk`, `name.github.io`), with its port if it has one, is 600 in `--text`, what they put in front of it is 400 in `--text-2`, and what doesn't fit goes from the front behind a …. A page without encryption that isn't on your own network has an open lock with "Not Secure" beside it; where the field is under 300 wide the words go and the open lock stays.
- **The site panel** (`panels/SitePanel.tsx`) hangs from the lock, or without one (its keys, the command bar) from the top of the page: a 330 wide popover whose head is the whole name, over as many lines as it takes. A row is an icon in `--text-2`, a title, a `--type-sm` line under it in `--text-2` with what is true now, and one control at the right: the app's own switch, `Select`, button or chevron. What was blocked unfolds under its row, so the switch stays where it is. The panel belongs to the tab in front and closes when another comes there. It says only what YARC knows: a permission has a row once the site has asked, and the count is of cookies, not of being signed in.
- **The Little Window's bar** names the site from the moment it is asked for, with a `.spinner` left of the name while it loads, so the name doesn't move. Clicking the name, or Edit URL's keys, turns the pill into the address field; Find in Page turns it into the find bar. Both are the pill itself (`--on-dark-fill`, `--on-dark` text), never something beside it. Under 560 wide the bar keeps only the profile's icon and the space's name, and Open in steps aside while you type.

## The floating player

- **Where it opens:** in the window's bottom corner on the sidebar's side, 12 from both edges, whatever the picture's shape; one too tall for the window makes the player smaller. Moved or resized, it opens there again, and goes up only as far as a taller picture needs to stay inside the window.
- **At rest** it is the picture and nothing else. Paused, the play button stays, so it doesn't look broken.
- **Under the pointer, or with a keyboard focus in it:** ✕ and – at the top left, Back to Tab at the top right, play/pause (42) between the two 15-second buttons (32), each on black at 45%, the time and the speaker at the bottom, and along the very bottom a 6px bar with a 14px white knob that can be dragged. White on the picture, darkened behind the words and buttons, so it reads on a white slide too.
- **Under 280 wide** the time goes, the icons are 16 and the bar is 4px without a knob (it shows with a keyboard focus).
- **Live** stands where the time would when there is no end, or one more than a week away; there is no bar and nothing to skip.

## Media cards

- **One card, two rows,** as wide as the sidebar's rows: what plays, then its buttons. The picture is 38 with `--radius-sm`, the song `--type-md` / 600, the artist `--type-sm` in `--text-2`; both end in an ellipsis, and the tooltip has them whole. A song without a picture has the site's icon on a tile of the same size, so nothing jumps when the picture arrives.
- **A site that names no song** gets its own 22px icon and the page's title on one line.
- **Buttons:** float (videos only) left, play/pause (30, `--text` at 8%) in the middle, the speaker right, ✕ at the end of the first row. Under the pointer they get darker (8%, play 14%): `--hover` is for the tinted sidebar and doesn't show on `--panel`. The picture and the words together are Back to Tab.
- **Several** stack with the newest in front and spread under the pointer or with a keyboard focus in them; more than fit half the window scroll.

## The reader

An article without the rest of its page (`src/main/core/reader-style.ts`). It is drawn inside the page, where `tokens.css` doesn't reach, so its values are written out there and follow the tokens: ink, `--line`, `--panel` with `--panel-edge` and `--shadow-lg`, `--radius-2xl` for the bar.

- **The light of the space.** A band of the scene's sky and horizon at the top fades into paper within 250px, the way the light lies over water. The paper has a trace of the horizon in it by day and of the sky at night, never pure white or black. It changes with the space while the reader is open.
- **The text.** A 640px column. Serif (Charter, Sitka, Georgia) or the system font, 16 to 24px, 19 to begin with, line height 1.62; the title and headings in Space Grotesk 700.
- **The bar.** One 40px bar at the bottom: smaller, larger, Serif, Sans, the minutes left, Done. It leaves while you scroll down and comes back when you scroll up, reach the end or get to it by keyboard. A 3px line at the top edge, in the accent, says how far you are.
- **The end.** A boat at rest on a waterline. Print and Save as PDF leave it out, with the colours and the bar.
- **Videos and sounds.** One that plays in the article stops on the page, and its copy in the reader goes on from the same second, as loud or as muted as it was. Closing the reader hands it back the same way. A film whose server only sends it whole can't go on at another moment, so the page's own is left as it is. A player elsewhere on the page just goes on.
- **Whose words.** A site is named by its address, never by the name it gives itself: `lkea.com` could sign as lKEA, which reads as IKEA. Nothing you could type into or press is copied from the page, and the reader closes the moment the page puts something in it or moves it.

## A shared tab

While a site is being shown a tab, that tab carries the `screen` icon in `--ring` at the end of its row (in the corner of a favorite) with "Stop Sharing with" and every site that sees it as its tooltip: a click stops them all. A closed folder shows the row, as it does for a tab that plays. While the page is in sight it has the ring of a page an AI app works in: someone besides you is in it. The picker (`panels/SharePicker.tsx`) opens with the tabs and picks nothing for you, except the screen when there is only one. Windows and screens are looked up when you go to them, with a 24px `.spinner` in the middle until they are there. Where macOS doesn't allow it, that place says what to turn on, with a button that opens the right page of System Settings.

## AI hints

A page on the list of AI-written sites is marked twice (`src/main/features/ai-hints.ts`). Its tab carries an "AI" badge on the favicon's corner: `--accent` with `--on-accent`, `--type-3xs` / 700, ringed in `--panel`; clicking it opens a popover that names the list. And on arriving at the site a notice hangs from the top edge of the page (`panels/AiNotice.tsx`, the `ai-notice` overlay): 40 tall, `--accent`, rounded only at the bottom with `--radius-2xl`, `--shadow-md`, led by the badge inverted. It slides down out of the edge in `--duration-rise`, stays 10 seconds (not counting while the pointer is on it) and leaves with its tab. Says who? is a dotted underline: pointing at it shows the list's name in a `--panel` card under the notice, with no click.

## The question

Before something that can't be taken back (deleting a space, a canvas or a Bend, clearing the archive, removing an extension, quitting or closing an incognito window while files download, leaving a page with unsaved changes), YARC asks in a card of its own, not in the system's alert (`src/renderer/src/question.css`). The window sinks into its scene's colour (the sky, darkened, mixed into `--scrim`), and the card is the one thing left in the light: `--panel`, `--radius-3xl`, `--shadow-lg`, 420px wide, a little above the middle. The question is in `--font-display` at `--type-3xl`; what it means is one paragraph in `--text-2`. Two buttons at the right: Cancel (Stay when the question is whether to leave a page), which has the focus and Esc, and the action by its own name in bold white on `--danger` with 6% black mixed in (5.3:1) (not the near-black `--text-on()` would pick: this card is the one place a button is filled with red, and it should read as that at a glance). A click beside the card is Cancel too. Either way the keys go back to where they went before: the panel that asked, or the page.

## Panels belong to the scene

The window, panels, questions and toasts share the same appearance (`themeForSpace` in `src/shared/sea.ts`). Sunrise and sunset still change the light in the scene.

- **Scene colours.** `--scene-sky` and `--scene-horizon` are two colours taken from the artwork: one pair per scene, with a darker pair for Sea and Harbour in Dark. Nordland in Dark and Luz in Light adjust the sky colour to keep the text readable. On a plain colour, and on a personal photo, they are the space's own colours.
- **Frame and sheet.** `--panel-frame` runs from sky to horizon and is for the part you steer with: the rail of Settings and the Library, the command bar. `--panel` is the quiet sheet you read on, with only a hint of the sky.
- **The rail is a sidebar.** Its chosen item looks like the window's current tab: `--active` with `--active-shadow`, its icon in `--accent`.
- **No blur.** A panel is a native view over the page's own, so `backdrop-filter` would find nothing under it. Panels are opaque, with `--panel-edge` as the light on their top edge.
- **Scrollbars** are thin and without arrows in every view on Windows and Linux (`base.css`); macOS keeps its own.

## Clear Browsing Data

A sheet, 460px wide (`panels/ClearData.tsx`). Whose data it is and how far back stand on top: a row of pills, like the Library's scope pills. Under a `--panel-line` hairline, one row per kind of data: a checkbox in `--accent`, its name at 500 over a `--type-sm` `--text-2` hint, and how much there is at the right in tabular figures. Only History is ticked when it opens. Then what stays, and, when it applies, what can't be cleared by time. The sheet is the question itself, so nothing asks again: Clear Data has the red fill of a question's button.

## Layers in a window

Native views, bottom to top: the window's UI (sidebar, pane bars), tab pages, the overlay (only while a panel is open), the Peek page, the permission prompt, the toasts (a view only as big as the stack), and a question (a view over the whole window, only while one is asked). CSS `z-index` is hardly used.

## Words

- Buttons, menu items, dialog titles and tooltips that name a command are in Title Case, with small words small: *Open in Split View*, *Delete Space…*. Labels, switches, hints, placeholders and tooltips that explain are sentences. One action has one name everywhere.
- An ellipsis (…) means something is still asked before anything happens.
- American spelling in the interface (*Color*, *favorites*), curly apostrophes, and "space" without a capital.
- YARC is restarted to update, not relaunched.

## Rules these values follow

- A colour used for a state (danger, warning, success, disabled, scrim) is a token in `tokens.css`, not a literal.
- No hex, `rgb()` or named colour outside `tokens.css`, `canvas.css` and `panels/spotlights.css`, and no radius, type size, duration or spacing written out in a unit: `pnpm lint` (Stylelint, `stylelint.config.mjs`) fails on one, in the editor and in CI. The few exceptions (a surface's own tokens, the hue wheel) carry a `stylelint-disable` comment saying why. A one-off tint is a token mixed with `transparent` (`color-mix(in srgb, var(--black) 32%, transparent)`).
- A radius, type size or duration that is on a scale uses its token. Spotlight pictures and what is drawn on a canvas keep their own values.
- A size the main process also needs lives in `src/shared/` and reaches the CSS as a custom property (`SIDEBAR_CSS_LENGTHS`, set in `src/renderer/src/api.ts`).
- The canvas's tokens are prefixed `--canvas-`; a spotlight picture placed on a board gets `--accent`, `--line` and `--hover` mapped from them.
- An inner corner is the outer one less the border between them (11 inside a 12 Settings card).
- `--text-3` keeps 4.5:1 on a panel over every scene; an e2e test in `spaces.spec.ts` measures it. A new scene gets its two colours in `tokens.css` and its name in that test.
