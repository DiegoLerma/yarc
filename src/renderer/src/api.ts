import { useEffect, useLayoutEffect, useState, type MouseEvent } from 'react'
import type { Action } from '../../shared/actions'
import type { ArcApi } from '../../shared/ipc'
import { SIDEBAR_CSS_LENGTHS } from '../../shared/sidebar-geometry'
import type { SpaceTheme } from '../../shared/sea'
import { bindingLabel, commandForInput, pressed, type CommandId, type Shortcuts } from '../../shared/keymap'
import { reconcileState, type IncomingAppState } from '../../shared/state-sync'
import type { AppState, ID, OverlayMode, Rect, Space } from '../../shared/types'

declare global {
  interface Window {
    arc: ArcApi
  }
}

export const arc = window.arc
export const isMac = arc.platform === 'darwin'
/** Windows, Linux: the strip across the top with the address, unless the setting moved it to the sidebar. */
export const showsToolbar = (state: AppState): boolean => !isMac && !state.settings.addressInSidebar
export const showsLockedTitleBar = (state: AppState): boolean => !isMac && state.settings.addressInSidebar && state.settings.titleBarLocked
document.documentElement.dataset.platform = arc.platform
const applyReduceMotion = (on: boolean) => document.documentElement.toggleAttribute('data-reduce-motion', on)
applyReduceMotion(arc.reduceMotion)
arc.onReduceMotion(applyReduceMotion)
const systemReducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
export const motionReduced = (): boolean => document.documentElement.hasAttribute('data-reduce-motion') || systemReducedMotion.matches
for (const [name, pixels] of Object.entries(SIDEBAR_CSS_LENGTHS)) document.documentElement.style.setProperty(name, `${pixels}px`)
// Chromium also gives the page the keys an input method uses, such as the Enter that accepts a word.
window.addEventListener('keydown', (event) => event.isComposing && event.stopImmediatePropagation(), true)
export const dispatch = (a: Action) => void arc.dispatch(a)
type SidebarMenu = { type: 'itemMenu' | 'folderMenu' | 'tabGroupMenu' | 'canvasMenu' | 'spaceMenu'; id: ID } | { type: 'sidebarMenu' }
export const openMenu = (menu: SidebarMenu) => (event: { preventDefault(): void; clientX: number; clientY: number }) => {
  event.preventDefault()
  dispatch({ ...menu, x: event.clientX, y: event.clientY })
}

export const pressedKeys = (event: KeyboardEvent) =>
  pressed({ code: event.code, key: event.key, control: event.ctrlKey, meta: event.metaKey, alt: event.altKey, shift: event.shiftKey })

let shortcuts: Shortcuts = {}
export const shortcutLabel = (id: CommandId): string => bindingLabel(id, isMac, shortcuts)
/** For a key main leaves to the page that has the keyboard. */
export const isShortcut = ({ code, key, ctrlKey, metaKey, altKey, shiftKey }: KeyboardEvent, id: CommandId): boolean =>
  commandForInput({ type: 'keyDown', code, key, control: ctrlKey, meta: metaKey, alt: altKey, shift: shiftKey }, isMac, shortcuts) === id
/** "Toggle sidebar (⌘S)" with the keys the command has now, and without the brackets once it has none. */
export function withShortcut(text: string, id: CommandId): string {
  const keys = shortcutLabel(id)
  return keys ? `${text} (${keys})` : text
}

/** The click of a button something opens under. */
export const withAnchor = (open: (anchor: Rect) => Action) => (event: MouseEvent<HTMLElement>) => {
  event.stopPropagation()
  dispatch(open(event.currentTarget.getBoundingClientRect().toJSON()))
}

export function useAppState(): AppState | undefined {
  const [state, setState] = useState<AppState>()
  useEffect(() => {
    let alive = true
    const take = (incoming: IncomingAppState) => {
      shortcuts = incoming.settings.shortcuts
      setState((prev) => reconcileState(prev, incoming))
    }
    void arc.getState().then((s) => alive && take(s))
    const off = arc.onState(take)
    return () => {
      alive = false
      off()
    }
  }, [])
  return state
}

/** `opened` counts changes of kind as they arrive, so a panel closed and reopened within one render still starts fresh. */
export function useOverlayMode(): { mode: OverlayMode; opened: number } {
  const [current, setCurrent] = useState<{ mode: OverlayMode; opened: number }>({ mode: { kind: 'none' }, opened: 0 })
  useEffect(() => {
    const take = (mode: OverlayMode) => setCurrent((c) => ({ mode, opened: c.opened + Number(mode.kind !== c.mode.kind) }))
    void arc.getOverlay().then(take)
    return arc.onOverlay(take)
  }, [])
  return current
}

export function activeSpace(state: AppState): Space {
  return state.spaces.find((s) => s.id === state.activeSpaceId) ?? state.spaces[0]
}

const systemDark = matchMedia('(prefers-color-scheme: dark)')
let spaceAppearance: Space['appearance']

function applyAppearance(): void {
  document.documentElement.dataset.appearance = spaceAppearance ?? (systemDark.matches ? 'dark' : 'light')
}
applyAppearance()
systemDark.addEventListener('change', applyAppearance)

export function useAppearance(appearance: Space['appearance']): void {
  useLayoutEffect(() => {
    spaceAppearance = appearance
    applyAppearance()
  }, [appearance])
}

export function useSpaceTheme(theme: SpaceTheme | undefined, solidFrame = false): void {
  // React may let the window be drawn before a useEffect runs: the next space's tabs then come in the last one's colours, and the fade jumps.
  useLayoutEffect(() => {
    if (!theme?.color) return
    document.documentElement.style.setProperty('--space', theme.color)
    document.documentElement.style.setProperty('--space-2', theme.color2 ?? theme.color)
  }, [theme?.color, theme?.color2])
  useLayoutEffect(() => {
    document.documentElement.dataset.scene = theme?.scene ?? ''
    document.body.classList.toggle('sea-space', Boolean(theme?.scene))
    document.body.classList.toggle('solid-frame', Boolean(theme?.scene && solidFrame))
  }, [theme?.scene, solidFrame])
  useAppearance(theme?.appearance)
}

export function cx(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(' ')
}

export function faviconFor(favicon?: string): string | undefined {
  return favicon && !favicon.startsWith('chrome://') ? favicon : undefined
}

export function displayHost(url: string): string {
  const u = URL.parse(url)
  if (!u || u.protocol === 'about:') return url
  return u.hostname.replace(/^www\./, '') || url
}
