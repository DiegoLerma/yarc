import type { OverlayMode, Rect, Settings } from './types.ts'

export const SIDEBAR_PAD = 8
export const SIDEBAR_GAP = 6
export const FLOATING_SIDEBAR_INSET = 4
export const TOP_BAR_HEIGHT = 32
export const URL_FIELD_HEIGHT = 36
/** The title bar YARC draws for `Settings.addressInSidebar` starts at the page beside a sidebar on the left, else at the window's left edge. */
export const titleBarStart = (settings: Pick<Settings, 'sidebarVisible' | 'sidebarRight'>, content: Rect): number => (settings.sidebarVisible && !settings.sidebarRight ? content.x : 0)

export const SIDEBAR_CSS_LENGTHS = {
  '--sidebar-pad': SIDEBAR_PAD,
  '--sidebar-gap': SIDEBAR_GAP,
  '--floating-sidebar-inset': FLOATING_SIDEBAR_INSET,
  '--top-bar-height': TOP_BAR_HEIGHT,
  '--url-field-height': URL_FIELD_HEIGHT
}

export const showsPeekingSidebar = (mode: OverlayMode): boolean => mode.kind === 'sidebar' || (mode.kind === 'extensions' && !!mode.overSidebar)
