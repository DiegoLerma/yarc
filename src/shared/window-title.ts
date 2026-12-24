import { findCanvas, findItem, tabTitle } from './tree.ts'
import type { AppState, Space } from './types.ts'

export const INCOGNITO_TITLE = 'YARC Incognito'

/** What the taskbar, the app switcher and the Mac's Window menu call a window. An incognito window doesn't say what it shows. */
export function windowTitle(state: AppState, space: Space): string {
  if (state.incognito) return INCOGNITO_TITLE
  const shown = space.activeItemId ?? ''
  const tab = findItem(state, shown)?.item
  const name = (tab ? tabTitle(tab, state.live[shown]?.title) : findCanvas(state, shown)?.canvas.name) || space.name
  return state.platform === 'darwin' ? name : `${name} – YARC`
}
