// The boards What's New opens for a big feature (docs/whats-new-canvas.md): made by hand on a canvas, saved with the feature.
import { isBoardBackground, isBoardItem, type CanvasScene } from '../../shared/canvas'
import aiApps from './boards/ai-apps.json'
import bends from './boards/bends.json'
import canvasNotes from './boards/canvas-notes.json'
import gallery from './boards/gallery.json'
import historySync from './boards/history-sync.json'
import liveFolders from './boards/live-folders.json'
import sea from './boards/sea.json'

/** The id a board's card of the releases page names; the image is written with it (src/main/features/whats-new-releases.webp). */
export const RELEASES_STILL = 'releases-still'

const board = (saved: { items: unknown[]; view?: CanvasScene['view']; background?: string }): CanvasScene => ({
  items: saved.items.filter(isBoardItem),
  view: saved.view,
  background: isBoardBackground(saved.background) ? saved.background : undefined
})

/** By spotlight id (src/shared/spotlights.ts). */
export const BOARDS: Record<string, CanvasScene> = {
  'ai-apps': board(aiApps),
  'bends': board(bends),
  'canvas-notes': board(canvasNotes),
  'gallery': board(gallery),
  'history-sync': board(historySync),
  'live-folders': board(liveFolders),
  'sea': board(sea)
}

export const hasBoard = (spotlightId: string): boolean => Object.hasOwn(BOARDS, spotlightId)
