import { readFile } from 'node:fs/promises'
import { TEXT_SIZE, type ReaderLight, type ReaderLook } from '../../shared/reader'
import { articleTools } from './reader-article'
import { READER_CSS, READER_MARKER } from './reader-style'
import { openReader, type ReaderDrawing } from './reader-view'
import { publicAsset } from './ui-origin'

const LEAST_TO_OFFER = 1000
const LEAST_WHEN_ASKED = 250

export const LOOK_FOR_READER = `new Promise((resolve) => {
  const look = () => resolve(globalThis.yarcReader ? 'open' : (${articleTools})().find(${LEAST_TO_OFFER}) ? 'offered' : null)
  requestIdleCallback(look, { timeout: 2000 })
})`
export const READER_CHANGE = 'globalThis.yarcReader?.nextChange() ?? null'
export const CLOSE_READER = 'globalThis.yarcReader?.close()'
export const lightingReader = (light: ReaderLight): string => `globalThis.yarcReader?.light(${JSON.stringify(light)})`

/** Taken apart here: a page can forbid turning text into elements (Trusted Types), in YARC's own world of it too. */
const shapesIn = (svg: string): ReaderDrawing['boat'] =>
  [...svg.matchAll(/<(\w+) ([^>]+)>/g)].map(([, shape, attributes]) => [shape!, Object.fromEntries([...attributes!.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]))])

export async function openingReader(look: ReaderLook, light: ReaderLight, still: boolean): Promise<string> {
  const [fontInBase64, boat] = await Promise.all([readFile(publicAsset('fonts/space-grotesk-700.woff2'), 'base64'), readFile(publicAsset('harbour/boat-1-sunset.svg'), 'utf8')])
  const drawing: ReaderDrawing = { marker: READER_MARKER, css: READER_CSS, fontInBase64, boat: shapesIn(boat), leastLetters: LEAST_WHEN_ASKED, textSize: TEXT_SIZE, look, light, still }
  return `(${openReader})((${articleTools})(), ${JSON.stringify(drawing)})`
}
