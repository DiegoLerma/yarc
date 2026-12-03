import { PANE_BAR, SPLIT_GAP } from './split.ts'
import type { Rect } from './types.ts'

export const DEVTOOLS_WIDTH = { min: 280, max: 1200 }
export const DEVTOOLS_HEIGHT = { min: 160, max: 1200 }
const PAGE_MIN = { width: 320, height: 200 }

export interface DevtoolsDock {
  bottom: boolean
  width: number
  height: number
  splitPaneBar: number
}

export function devtoolsWidthWithin(contentWidth: number, wanted: number): number {
  const roomy = Math.max(DEVTOOLS_WIDTH.min, Math.min(wanted, DEVTOOLS_WIDTH.max, contentWidth - PAGE_MIN.width - SPLIT_GAP))
  return Math.round(Math.max(0, Math.min(roomy, contentWidth - SPLIT_GAP)))
}

export function devtoolsHeightWithin(paneHeight: number, wantedWithBar: number, splitPaneBar: number): number {
  const roomBesidePage = paneHeight - splitPaneBar - PAGE_MIN.height - SPLIT_GAP
  const roomBesidePageBar = paneHeight - splitPaneBar - SPLIT_GAP
  const fitted = Math.max(PANE_BAR, Math.min(Math.max(wantedWithBar, DEVTOOLS_HEIGHT.min), DEVTOOLS_HEIGHT.max, roomBesidePage))
  return Math.round(Math.max(0, Math.min(fitted, roomBesidePageBar)))
}

export function dockedDevtoolsLayout(content: Rect, dock: DevtoolsDock): { page: Rect; bar: Rect; devtools: Rect } {
  if (dock.bottom) {
    const height = devtoolsHeightWithin(content.height, dock.height, dock.splitPaneBar)
    const pageHeight = Math.max(0, content.height - height - SPLIT_GAP)
    const y = content.y + pageHeight + SPLIT_GAP
    const barHeight = Math.min(PANE_BAR, height)
    return {
      page: { ...content, height: pageHeight },
      bar: { x: content.x, y, width: content.width, height: barHeight },
      devtools: { x: content.x, y: y + barHeight, width: content.width, height: height - barHeight }
    }
  }
  const width = devtoolsWidthWithin(content.width, dock.width)
  const pageWidth = Math.max(0, content.width - width - SPLIT_GAP)
  const x = content.x + pageWidth + SPLIT_GAP
  return {
    page: { ...content, width: pageWidth },
    bar: { x, y: content.y, width, height: PANE_BAR },
    devtools: { x, y: content.y + PANE_BAR, width, height: Math.max(0, content.height - PANE_BAR) }
  }
}
