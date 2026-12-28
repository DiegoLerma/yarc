export const READER_MARKER = 'data-yarc-reader'

/** The user's own style sheet, which a page can't override: the reader over everything, the page still behind it, and only the reader on paper. */
export const PAGE_WHILE_READING = `
html:has(> dialog[${READER_MARKER}]) { overflow: hidden !important; }
html:has(> dialog[${READER_MARKER}]) :is([popover]:not([data-yarc-float]), [popover]:not([data-yarc-float]) *) { visibility: hidden !important; }
dialog[${READER_MARKER}] {
  all: initial !important; display: block !important; position: fixed !important; inset: 0 !important; user-select: text !important;
  width: 100% !important; height: 100% !important; overflow: hidden !important;
}
dialog[${READER_MARKER}]::backdrop { display: none !important; }
@media print {
  html:has(> dialog[${READER_MARKER}]) > :not(dialog[${READER_MARKER}]) { display: none !important; }
  html:has(> dialog[${READER_MARKER}]) { overflow: visible !important; }
  dialog[${READER_MARKER}] { position: absolute !important; height: auto !important; overflow: visible !important; }
}
`

/** The look is docs/design.md's; the tokens themselves don't reach into a page. */
export const READER_CSS = `
:host { all: initial !important; display: block !important; }
*, ::before, ::after { box-sizing: border-box; }
.scroller {
  --ink: #23212b; --faint: #55536a; --line: rgb(20 24 48 / .12); --fill: rgb(0 0 0 / .055);
  --sky: oklch(from var(--scene-sky) .85 calc(min(c, .13) * .5) h);
  --horizon: oklch(from var(--scene-horizon) .92 calc(min(c, .13) * .5) h);
  --paper: oklch(from var(--scene-horizon) .985 min(c, .008) h);
  --water: oklch(from var(--scene-sky) .77 min(c, .08) h);
  --accent: oklch(from var(--space) min(l, .5) c h);
  --panel: color-mix(in oklab, var(--scene-sky) 4%, #fdfdfe);
  --edge: inset 0 1px rgb(255 255 255 / .65);
  --shadow: 0 24px 64px rgb(20 10 40 / .28), 0 2px 8px rgb(20 10 40 / .12);
  --system: 'Segoe UI Variable Text', 'Segoe UI', -apple-system, system-ui, sans-serif;
  --face: Charter, 'Sitka Text', 'Source Serif 4', Georgia, serif;
  --display: 'YARC Space Grotesk', var(--system);
  --code: ui-monospace, 'Cascadia Code', Menlo, Consolas, monospace;
  position: fixed; inset: 0; direction: ltr; overflow: auto; overscroll-behavior: contain; container-type: scroll-state; scroll-timeline: --reading; outline: none;
  color-scheme: light; scrollbar-width: thin; scrollbar-color: color-mix(in oklab, var(--ink) 28%, transparent) transparent;
  background: var(--paper); color: var(--ink); font: 14px/1.4 var(--system);
}
.dark {
  --ink: #e9e6f0; --faint: #c3c6da; --line: rgb(255 255 255 / .14); --fill: rgb(255 255 255 / .09);
  --sky: oklch(from var(--scene-sky) .31 min(c, .11) h);
  --horizon: oklch(from var(--scene-horizon) .35 calc(min(c, .13) * .65) h);
  --paper: oklch(from var(--scene-sky) .235 min(c, .028) h);
  --water: oklch(from var(--scene-sky) .5 min(c, .08) h);
  --accent: oklch(from var(--space) max(l, .75) min(c, .13) h);
  --panel: color-mix(in oklab, var(--scene-sky) 20%, #1b1b23);
  --edge: inset 0 1px rgb(255 255 255 / .12);
  --shadow: 0 24px 64px rgb(0 0 0 / .55), 0 2px 8px rgb(0 0 0 / .3);
  color-scheme: dark;
}
.sans { --face: var(--system); }
.progress { position: fixed; inset: 0 0 auto; height: 3px; background: var(--accent); transform-origin: 0; animation: read linear both; animation-timeline: --reading; z-index: 1; }
@keyframes read { from { transform: scaleX(0); } }
main { min-height: 100%; padding: 56px 34px 160px; background: linear-gradient(var(--sky), var(--horizon) 150px, var(--paper) 250px); }
article { max-width: 640px; margin: 0 auto; overflow-wrap: break-word; }
.site, .line { margin: 0; color: var(--faint); }
h1 { margin: 8px 0 14px; font: 700 42px/1.12 var(--display); letter-spacing: -.015em; text-wrap: balance; }
.body { margin-top: 34px; font: var(--size)/1.62 var(--face); font-variant-numeric: lining-nums; }
p, ul, ol, dl, blockquote { margin: 0 0 1.1em; }
.body :is(h2, h3, h4, h5, h6) { margin: 1.8em 0 .6em; font: 700 1.16em/1.3 var(--display); text-wrap: balance; }
.body h2 { font-size: 1.42em; }
.body > :first-child { margin-top: 0; }
a { color: inherit; text-decoration: underline; text-decoration-color: var(--accent); text-decoration-thickness: 1px; text-underline-offset: .18em; }
a:any-link:hover { color: var(--accent); }
:is(h2, h3, h4, h5, h6) a { text-decoration: none; }
ul, ol { padding-inline-start: 1.4em; }
li { margin-bottom: .4em; }
li > :is(ul, ol) { margin: .4em 0 0; }
dt { font-weight: 600; }
dd { margin: 0 0 .8em 1.4em; }
blockquote { padding-inline-start: 1.1em; border-inline-start: 3px solid color-mix(in oklab, var(--accent) 45%, transparent); }
:is(li, dd, blockquote, td, th, figcaption) > p:last-child { margin-bottom: 0; }
sup, sub { font-size: .7em; line-height: 0; }
pre, code, kbd, samp { font-family: var(--code); font-size: .84em; }
:is(code, kbd, samp) { padding: .12em .34em; border-radius: 4px; background: var(--fill); }
pre { margin: 0 0 1.4em; padding: 14px 16px; border-radius: 8px; background: var(--fill); line-height: 1.55; overflow: auto; tab-size: 4; }
pre code { padding: 0; background: none; font-size: 1em; }
.wide { margin: 0 0 1.4em; overflow-x: auto; }
table { border-collapse: collapse; font-size: .84em; line-height: 1.45; }
:is(td, th) { padding: 8px 18px 8px 0; border-bottom: 1px solid var(--line); text-align: start; vertical-align: top; }
caption { padding-bottom: 8px; text-align: start; color: var(--faint); }
img, video { max-width: 100%; height: auto; border-radius: 8px; vertical-align: middle; }
audio { width: 100%; }
figure { margin: 1.7em 0; }
figcaption { margin-top: 10px; font: .74em/1.45 var(--system); color: var(--faint); }
hr { margin: 2em 0; border: 0; border-top: 1px solid var(--line); }
summary { cursor: pointer; }
.body summary > :is(p, h2, h3, h4, h5, h6) { display: inline; margin: 0 .4em 0 0; }
.end { margin-top: 48px; border-bottom: 2px solid var(--water); overflow: hidden; }
.end svg { display: block; width: 164px; margin: 0 0 -9px -8px; }
.dark .end svg { filter: brightness(1.5); }
.bar {
  position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%); display: flex; align-items: center; gap: 2px; height: 40px; padding: 0 5px;
  border: 1px solid var(--line); border-radius: 12px; background: var(--panel); box-shadow: var(--edge), var(--shadow);
  font: 600 13px/1 var(--system); white-space: nowrap; user-select: none; transition: opacity .18s ease-out, translate .18s ease-out;
}
.bar button { height: 30px; padding: 0 11px; border: 0; border-radius: 8px; background: none; color: inherit; font: inherit; }
.bar button:hover, .bar [aria-pressed=true] { background: var(--fill); }
.bar [aria-disabled=true] { opacity: .4; background: none; }
.bar i { width: 1px; height: 18px; margin: 0 5px; background: var(--line); }
.small-letter { font-size: 12px; }
.large-letter { font-size: 17px; }
.time-left { padding: 0 8px; font-weight: 400; color: var(--faint); font-variant-numeric: tabular-nums; }
@container scroll-state(scrolled: bottom) and scroll-state(scrollable: bottom) {
  .bar:not(:hover, :has(:focus-visible)) { opacity: 0; translate: 0 8px; pointer-events: none; }
}
:focus-visible:not(.scroller) { outline: 2px solid var(--accent); outline-offset: 2px; }
::selection { background: color-mix(in oklab, var(--accent) 32%, transparent); }
.still .bar { transition: none; }
@media (prefers-reduced-motion: reduce) { .bar { transition: none; } }
@media (max-width: 520px) {
  main { padding-top: 44px; }
  h1 { font-size: 28px; line-height: 1.15; }
  .body { margin-top: 26px; font-size: calc(var(--size) - 2px); }
  .date { display: none; }
}
@media (max-width: 400px) { .time-left { display: none; } }
@media print {
  .scroller { --ink: #000; --faint: #444; --line: #ccc; --fill: transparent; position: static; overflow: visible; }
  .progress, .bar, .end { display: none; }
  main { padding: 0; }
  pre { white-space: pre-wrap; border: 1px solid var(--line); }
  img, figure, tr, pre { break-inside: avoid; }
}
`
