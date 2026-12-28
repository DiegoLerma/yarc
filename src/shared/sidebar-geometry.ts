import type { OverlayMode, Settings } from './types.ts'

export const SIDEBAR_PAD = 8
export const SIDEBAR_GAP = 6
export const FLOATING_SIDEBAR_INSET = 4
export const TOP_BAR_HEIGHT = 32
export const URL_FIELD_HEIGHT = 36
/** --duration-slide (tokens.css): what the UI moves goes along with the pages. */
export const SIDEBAR_SLIDE_MS = 160
/** How far the title bar YARC draws for `Settings.addressInSidebar` stays off the window's sides: it covers the page, never the sidebar. Locked, it reaches the right corner, and a sidebar there starts below it. */
export function titleBarInsets({ sidebarVisible, sidebarRight, sidebarWidth, titleBarLocked }: Pick<Settings, 'sidebarVisible' | 'sidebarRight' | 'sidebarWidth' | 'titleBarLocked'>): { left: number; right: number } {
  const sidebar = sidebarVisible ? sidebarWidth : 0
  return { left: sidebarRight ? 0 : sidebar, right: sidebarRight && !titleBarLocked ? sidebar : 0 }
}

export const SIDEBAR_CSS_LENGTHS = {
  '--sidebar-pad': SIDEBAR_PAD,
  '--sidebar-gap': SIDEBAR_GAP,
  '--floating-sidebar-inset': FLOATING_SIDEBAR_INSET,
  '--top-bar-height': TOP_BAR_HEIGHT,
  '--url-field-height': URL_FIELD_HEIGHT
}

export const showsPeekingSidebar = (mode: OverlayMode): boolean => mode.kind === 'sidebar' || (mode.kind === 'extensions' && !!mode.overSidebar)
