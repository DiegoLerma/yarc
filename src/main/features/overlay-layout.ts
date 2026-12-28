import type { Point, Rectangle } from 'electron'
import { AI_NOTICE } from '../../shared/ai-sites'
import { FLOATING_SIDEBAR_INSET, SIDEBAR_GAP, SIDEBAR_PAD, TOP_BAR_HEIGHT, URL_FIELD_HEIGHT, titleBarInsets } from '../../shared/sidebar-geometry'
import type { OverlayMode, Rect, Settings } from '../../shared/types'
import { PROMPT_WIDTH, type PromptAnchor } from '../core/prompt-view'
import { PAD, TRAFFIC_LIGHTS, TRAFFIC_LIGHTS_WIDTH } from '../core/window'

export interface WindowFrame {
  size: { width: number; height: number }
  content: Rect
  /** The active pane's in a split. */
  activePage: Rect
  peekArea: Rect
  settings: Pick<Settings, 'sidebarVisible' | 'sidebarWidth' | 'sidebarRight' | 'titleBarLocked'>
  sidebarRevealed: boolean
  /** The toolbar's strip, which holds the address. */
  captionHeight: number
  /** Above the page: the toolbar's strip or the locked title bar. */
  topBarHeight: number
}

function peekingSidebarStrip({ size, settings, topBarHeight }: WindowFrame): Rectangle {
  const sidebarWidth = settings.sidebarWidth + PAD
  return { x: settings.sidebarRight ? size.width - sidebarWidth : 0, y: topBarHeight, width: sidebarWidth, height: size.height - topBarHeight }
}

export function overlayRect(mode: OverlayMode, frame: WindowFrame, tabDrag: boolean): Rectangle | undefined {
  const { width, height } = frame.size
  const whole = { x: 0, y: 0, width, height }
  const { content, settings } = frame
  const centeredX = (cardWidth: number) => Math.round(content.x + (content.width - cardWidth) / 2)
  switch (mode.kind) {
    case 'none':
      return undefined
    case 'sidebar':
      return tabDrag ? { x: 0, y: frame.topBarHeight, width, height: height - frame.topBarHeight } : peekingSidebarStrip(frame)
    case 'title-bar': {
      const { left, right } = titleBarInsets(settings)
      return { x: left, y: 0, width: width - left - right, height: TOP_BAR_HEIGHT }
    }
    case 'extensions':
      return mode.overSidebar ? peekingSidebarStrip(frame) : whole
    case 'adblock':
    case 'ai-hints':
    case 'bends':
      return whole
    case 'bend-editor': {
      if (mode.picking) return content
      const panelWidth = Math.min(BEND_EDITOR.margin + (mode.tab === 'code' ? BEND_EDITOR.wide : BEND_EDITOR.width) + BEND_EDITOR.margin, content.width)
      return { x: content.x + content.width - panelWidth, y: content.y, width: panelWidth, height: Math.min(content.height, (mode.height ?? content.height) + 2 * BEND_EDITOR.margin) }
    }
    case 'peek':
      return frame.peekArea
    case 'command':
    case 'split-drop':
    case 'capture':
    case 'agent-note':
      return content
    case 'notice': {
      const cardWidth = Math.min(440, content.width - 24)
      return { x: centeredX(cardWidth), y: content.y + 16, width: cardWidth, height: 44 }
    }
    case 'ai-notice': {
      const width = Math.min(720, content.width - 24)
      return { x: centeredX(width), y: content.y, width, height: AI_NOTICE.height + (mode.explained ? AI_NOTICE.explanationRoom : AI_NOTICE.shadowRoom) }
    }
    case 'find': {
      const page = frame.activePage
      const cardWidth = Math.min(380, page.width - 24)
      return { x: page.x + page.width - cardWidth - 12, y: page.y + 12, width: cardWidth, height: 60 }
    }
    case 'tour': {
      const cardWidth = Math.min(488, Math.max(360, Math.round(content.width * 0.46)), content.width - 24)
      const cardHeight = cardWidth < 300 ? 148 : 136
      return { x: centeredX(cardWidth), y: content.y + content.height - cardHeight - 16, width: cardWidth, height: cardHeight }
    }
    default:
      return whole
  }
}

export const BEND_EDITOR = { width: 320, wide: 560, margin: 12 }

/** In the sidebar's top bar at the window's outer corner, and as much lower as the revealed sidebar is inset. */
export function trafficLightsAt(frame: WindowFrame): Point {
  return {
    x: frame.settings.sidebarRight ? frame.size.width - TRAFFIC_LIGHTS.x - TRAFFIC_LIGHTS_WIDTH : TRAFFIC_LIGHTS.x,
    y: TRAFFIC_LIGHTS.y + (frame.sidebarRevealed ? FLOATING_SIDEBAR_INSET : 0)
  }
}

export function promptAnchor(frame: WindowFrame, fullscreenPage: boolean): PromptAnchor {
  const { settings, content, sidebarRevealed } = frame
  if (frame.captionHeight && !fullscreenPage) return { arrow: true, x: Math.round(content.x + content.width / 2), y: frame.captionHeight - 2 }
  if ((settings.sidebarVisible || sidebarRevealed) && !fullscreenPage) {
    const inset = sidebarRevealed ? FLOATING_SIDEBAR_INSET : 0
    const fieldRight = settings.sidebarRight ? frame.size.width - 10 : inset + settings.sidebarWidth - 6
    const sidebarTop = sidebarRevealed || settings.sidebarRight ? frame.topBarHeight : 0
    const fieldBottom = inset + sidebarTop + SIDEBAR_PAD + TOP_BAR_HEIGHT + SIDEBAR_GAP + URL_FIELD_HEIGHT
    return { arrow: true, x: fieldRight - 22, y: fieldBottom + 2 }
  }
  const x = settings.sidebarRight ? content.x + content.width - PROMPT_WIDTH - 12 : content.x + 12
  return { arrow: false, x, y: content.y + 12 }
}

const PEEK_FIND_BAR = 44

export function peekRects(area: Rect, finding: boolean): { card: Rect; page: Rect; pageInWindow: Rectangle } {
  const margin = Math.round(Math.max(56, area.width * 0.08))
  const card = { x: margin, y: 4, width: Math.max(100, area.width - 2 * margin), height: Math.max(100, area.height - 8) }
  const findBar = finding ? PEEK_FIND_BAR : 0
  const page = { ...card, y: card.y + findBar, height: card.height - findBar }
  return { card, page, pageInWindow: { ...page, x: area.x + page.x, y: area.y + page.y } }
}
