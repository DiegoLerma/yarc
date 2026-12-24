// Makes the README's pictures from the real app, on demo pages under invented .test domains, with the camera of film.mjs:
//   pnpm build && node scripts/readme-media/record.mjs [name…] [--site=<folder>]
// Needs ffmpeg, and Python 3 with Pillow and NumPy. With --site it makes the pictures of yarc.app in that folder instead:
// clips as MP4 and WebM with a poster, stills as WebP, all without the README's frame because the page has its own.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { develop, developForSite, developStill, developStillForSite } from './develop.mjs'
import { openFilm } from './film.mjs'
import { moveIn, scenes, siteScenes } from './scenes.mjs'

const PICTURES = join(import.meta.dirname, '../../docs/screenshots')
const site = process.argv.find((given) => given.startsWith('--site='))?.slice('--site='.length)
const known = site ? { ...scenes, ...siteScenes } : scenes
const wanted = process.argv.slice(2).filter((given) => !given.startsWith('--'))
const unknown = wanted.filter((name) => !known[name])
if (unknown.length) {
  console.error(`No picture ${site ? 'of yarc.app' : 'of the README'} is called ${unknown.join(' or ')}. There are: ${Object.keys(known).join(', ')}`)
  process.exit(1)
}
if (site) mkdirSync(site, { recursive: true })

async function makeForReadme(_scene, name, out, clip) {
  await developStill(join(out, `${name}.png`), join(PICTURES, clip ? `${name}-still.webp` : `${name}.webp`))
  if (!clip) return
  await develop(clip)
  copyFileSync(`${clip.file}.webp`, join(PICTURES, `${name}.webp`))
}

async function makeForSite({ siteWidth }, name, out, clip) {
  if (!clip) return developStillForSite(join(out, `${name}.png`), join(site, `${name}.webp`), siteWidth)
  await developForSite(clip)
  for (const file of [`${name}.mp4`, `${name}.webm`, `${name}-poster.webp`]) copyFileSync(join(out, file), join(site, file))
}

async function shootScene(scene, out) {
  const film = await openFilm({ out, ...scene })
  try {
    await (scene.moveIn ?? moveIn)(film)
    await scene.play(film)
    return await film.end()
  } finally {
    await film.close()
  }
}

for (const name of wanted.length ? wanted : Object.keys(known)) {
  const out = mkdtempSync(join(tmpdir(), `yarc-${name}-`))
  try {
    const clip = await shootScene(known[name], out)
    await (site ? makeForSite : makeForReadme)(known[name], name, out, clip)
    console.log(`${name}: ${clip ? `${(clip.frames / clip.fps).toFixed(1)} s` : 'a picture'}`)
  } finally {
    rmSync(out, { recursive: true, force: true, maxRetries: 5 })
  }
}
