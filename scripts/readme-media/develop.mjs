import { spawn } from 'node:child_process'
import { join } from 'node:path'

// GitHub shows the window 782 pixels wide: a still is sharp on every screen, a clip as sharp as its weight allows.
const README_CLIP = { width: 1104, quality: 74 }
const README_STILL_WIDTH = 1564
// Chromium skips about a third of the frames of a WebP this large at 60, also on a quiet computer.
const README_FPS = 30
// Twice what yarc.app gives a picture, for sharp screens.
const SITE_WIDTH = 2176
export const LOOP_SECONDS = 0.3

const QUIET = ['-hide_banner', '-loglevel', 'error', '-y']
const BT709 = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv']
const evenly = (side) => Math.round(side / 2) * 2

const succeeded = (name, running) =>
  new Promise((resolve, reject) => {
    running.once('error', reject)
    running.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`${name} ended with ${code}`))))
  })

const ffmpeg = (...given) => succeeded('ffmpeg', spawn('ffmpeg', [...QUIET, ...given.flat()], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, SVT_LOG: '1' } }))

export const losslessArguments = (file, { width, height }, fps) =>
  [...QUIET, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-r', String(fps), '-i', '-', '-c:v', 'libx264rgb', '-pix_fmt', 'bgr24', '-preset', 'ultrafast', '-qp', '0', file]

const endMeltsIntoStart = ({ frames, fps }, fade = Math.round(LOOP_SECONDS * fps)) =>
  `[0]split[whole][start];[whole]trim=start_frame=${fade},setpts=PTS-STARTPTS,fps=${fps}[rest];[start]trim=end_frame=${fade},setpts=PTS-STARTPTS,fps=${fps}[again];` +
  `[rest][again]xfade=duration=${fade / fps}:offset=${(frames - 2 * fade) / fps}`

const python = (script, ...given) =>
  spawn(process.platform === 'win32' ? 'python' : 'python3', ['-B', join(import.meta.dirname, script), ...given.map(String)], { stdio: ['pipe', 'inherit', 'inherit'] })

export async function develop(clip) {
  const { width, quality } = README_CLIP
  const height = evenly((width * clip.height) / clip.width)
  const drawing = `${endMeltsIntoStart(clip)},fps=${README_FPS},scale=${width}:${height}:flags=lanczos,format=rgb24`
  const film = spawn('ffmpeg', [...QUIET, '-threads', '4', '-i', clip.master, '-filter_complex', drawing, '-f', 'rawvideo', '-'], { stdio: ['ignore', 'pipe', 'inherit'] })
  const writer = python('webp.py', `${clip.file}.webp`, width, height, README_FPS, quality)
  film.stdout.pipe(writer.stdin).on('error', () => {})
  await Promise.all([succeeded('ffmpeg', film), succeeded('webp.py', writer)])
}

export const developStill = (picture, to) => succeeded('frame.py', python('frame.py', picture, to, README_STILL_WIDTH))

export async function developForSite({ master, file, frames, fps }) {
  const small = `scale=${SITE_WIDTH}:-2:flags=lanczos+accurate_rnd+full_chroma_int`
  const loops = `${endMeltsIntoStart({ frames, fps })},${small}:out_color_matrix=bt709:out_range=tv`
  await ffmpeg('-i', master, '-vf', `trim=start_frame=${Math.round(LOOP_SECONDS * fps)},${small}`, '-frames:v', '1', '-quality', '90', `${file}-poster.webp`)
  // One after the other and with few threads: at this size every thread keeps many megabytes.
  await ffmpeg('-threads', '4', '-i', master, '-filter_complex', `${loops},format=yuv420p`, '-c:v', 'libx264', '-threads', '6', '-preset', 'slower', '-tune', 'animation', '-crf', '21', BT709, '-movflags', '+faststart', `${file}.mp4`)
  await ffmpeg('-threads', '4', '-i', master, '-filter_complex', `${loops},format=yuv420p10le`, '-c:v', 'libsvtav1', '-preset', '5', '-crf', '42', '-g', String(fps * 5), '-svtav1-params', 'tune=0:lp=3', BT709, `${file}.webm`)
}

export const developStillForSite = (picture, to, width = SITE_WIDTH) => ffmpeg('-i', picture, '-vf', `scale=${width}:-2:flags=lanczos,format=rgb24`, '-quality', '90', '-preset', 'text', to)
