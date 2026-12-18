# Editing the Day cycle icons

Each quarter hour has its own drawing. For example, `1415.svg` is the source for
`1415.png` at 14:15 local time. YARC reads the finished PNGs. These tools only run
when you use them.

## Edit one drawing

From the repository root, run this with Node.js 24. The export needs no packages.

```sh
node scripts/day-cycle/export.mjs ../my-cycle
```

Open any of the 96 SVGs in a vector editor such as Inkscape. Keep the 160 × 160
viewBox, transparent background and gradients. Save as plain SVG with the same name.
The exporter requires a new directory each time to protect your edits.

To keep a hand-drawn change across exports, copy just that SVG into
`scripts/day-cycle/`. For example, `scripts/day-cycle/1415.svg` replaces the generated
drawing for 14:15. Other times still follow the generator. Remove that override to
let the generator draw 14:15 again.

## Change the whole cycle

Edit [artwork.mts](artwork.mts), then export to a fresh directory.

- `arms` and `stem` define the Y. The two edge paths catch light inside its arms.
- `dayCycleSvg` places the sun and moon. Times are decimal hours, so 14:15 is `14.25`.
- `halo` paints sunlight, shadows and reflections. In `day`, keep the white disc above
  the reflections so the rim stays even where it crosses the Y. The North Star peaks at 18:00.
- `crescent` sets the cut of the moon. `moonFace` shades it from indigo to amber.
  `night` casts that light onto the Y. The face and border follow the same curve.

## Render and check

Run `pnpm install` in the repository and put `rsvg-convert` on your PATH
(`librsvg2-bin` on Ubuntu or `brew install librsvg` on macOS).
The renderer reads the exported SVGs, including your edits, and writes or replaces
256 × 256 PNGs alongside them. It leaves the SVGs alone.

```sh
pnpm exec electron scripts/day-cycle/render.mjs ../my-cycle
```

Review the changed PNGs at icon size. Copy only those PNGs to
`src/renderer/public/day-cycle/`. Commit them with the corresponding generator
change or SVG override. To compare the repository sources with all 96 shipped
assets without writing any files there, run

```sh
pnpm exec electron scripts/day-cycle/render.mjs --check
```

The check requires the PNGs from [the Day cycle feature](https://github.com/yenebeb/yarc/pull/320).
It compares bytes, so renderer versions matter. The reference set matches on Linux
with librsvg 2.58.0, Cairo 1.18.0 and Electron 45.8.0. The 18:00 frame uses
Electron's Chromium like the static icon. The other 95 use librsvg. On headless
Linux, prefix the Electron commands with `xvfb-run -a`.
