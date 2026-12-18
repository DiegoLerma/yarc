import { SPLIT_GAP } from './split.ts'
import type { Rect } from './types.ts'

export const AI_CHAT_WIDTH = { min: 300, max: 600, default: 380 }
const PAGE_MIN_WIDTH = 320

export function aiChatWidthWithin(availableWidth: number, wanted: number): number {
  const maxAllowed = Math.min(AI_CHAT_WIDTH.max, availableWidth - PAGE_MIN_WIDTH - SPLIT_GAP)
  if (maxAllowed < AI_CHAT_WIDTH.min) return 0
  return Math.round(Math.max(AI_CHAT_WIDTH.min, Math.min(wanted, maxAllowed)))
}

/** Splits the content area into the page area and a docked AI chat panel on the side opposite the sidebar. Returns undefined panel when the window is too narrow so the stored preference stays untouched. */
export function dockedAiChatLayout(content: Rect, wantedWidth: number, onLeft: boolean): { page: Rect; panel?: Rect } {
  const width = aiChatWidthWithin(content.width, wantedWidth)
  if (!width) return { page: content }
  const pageWidth = content.width - width - SPLIT_GAP
  if (onLeft) {
    return {
      panel: { x: content.x, y: content.y, width, height: content.height },
      page: { x: content.x + width + SPLIT_GAP, y: content.y, width: pageWidth, height: content.height }
    }
  }
  return {
    page: { x: content.x, y: content.y, width: pageWidth, height: content.height },
    panel: { x: content.x + pageWidth + SPLIT_GAP, y: content.y, width, height: content.height }
  }
}
