import { PANE_BAR, SPLIT_GAP } from './split.ts'
import type { Rect } from './types.ts'

export const SIDE_PANEL_WIDTH = { min: 280, max: 720, default: 380 }
const MIN_USABLE_PANEL_WIDTH = 180
const PAGE_MIN_WIDTH = 320

export function sidePanelWidthWithin(contentWidth: number, wanted: number): number {
  const safeWanted = Number.isFinite(wanted) ? wanted : SIDE_PANEL_WIDTH.default
  const maxForPage = Math.max(0, contentWidth - PAGE_MIN_WIDTH - SPLIT_GAP)
  if (maxForPage < MIN_USABLE_PANEL_WIDTH) return 0
  const minAllowed = Math.min(SIDE_PANEL_WIDTH.min, maxForPage)
  const roomy = Math.max(minAllowed, Math.min(safeWanted, SIDE_PANEL_WIDTH.max, maxForPage))
  return Math.round(Math.max(0, Math.min(roomy, contentWidth - SPLIT_GAP)))
}

export function dockedSidePanelLayout(content: Rect, wantedWidth: number): { main: Rect; bar: Rect; panel: Rect } {
  const width = sidePanelWidthWithin(content.width, wantedWidth)
  if (width === 0) {
    return {
      main: content,
      bar: { x: content.x + content.width, y: content.y, width: 0, height: 0 },
      panel: { x: content.x + content.width, y: content.y, width: 0, height: 0 }
    }
  }
  const mainWidth = Math.max(0, content.width - width - SPLIT_GAP)
  const x = content.x + mainWidth + SPLIT_GAP
  const barHeight = Math.min(PANE_BAR, content.height)
  return {
    main: { ...content, width: mainWidth },
    bar: { x, y: content.y, width, height: barHeight },
    panel: { x, y: content.y + barHeight, width, height: Math.max(0, content.height - barHeight) }
  }
}
