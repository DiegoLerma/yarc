import { Fragment, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { pinnedOf } from '../../shared/extension-pins'
import type { AppState, ID } from '../../shared/types'
import { cx, dispatch, showsToolbar, withAnchor } from './api'
import { Icon } from './icons'
import './extension-bar.css'

interface ActionState {
  actions: { id: string }[]
}

interface BrowserActionApi {
  addEventListener(name: 'update', listener: (state: ActionState) => void): void
  removeEventListener(name: 'update', listener: (state: ActionState) => void): void
  getState(partition: string): Promise<ActionState>
  addObserver(partition: string): void
  removeObserver(partition: string): void
  activate(partition: string, details: { eventType: 'click'; extensionId: string; tabId: number; alignment: string; anchorRect: { x: number; y: number; width: number; height: number } }): Promise<void>
}

/** What electron-chrome-extensions' preload exposes to the pages that show extension buttons. */
export const browserAction = (): BrowserActionApi => (globalThis as unknown as { browserAction: BrowserActionApi }).browserAction

export const partitionOf = (profileId: ID) => `persist:profile-${profileId}`

/** Ids the library has state for: a `browser-action` button throws if drawn before that. */
export function useBrowserActions(partition: string, enabled = true): Set<string> {
  const [ids, setIds] = useState<Set<string>>(new Set())
  useEffect(() => {
    // Before the profile's extensions start, the library drops the subscription for good.
    if (!enabled) return
    const onUpdate = (state: ActionState) => {
      setIds(new Set(state.actions.map((action) => action.id)))
      // A standalone button only redraws when one of its attributes changes.
      for (const button of document.querySelectorAll<HTMLButtonElement & { update(): void }>('button[is="browser-action"]')) button.update()
    }
    const api = browserAction()
    api.addEventListener('update', onUpdate)
    api.addObserver(partition)
    void api.getState(partition)
    return () => {
      api.removeEventListener('update', onUpdate)
      api.removeObserver(partition)
    }
  }, [partition, enabled])
  return ids
}

export function ExtensionButton({ id, profileId, tab, alignment }: { id: string; profileId: ID; tab?: number; alignment: string }) {
  return <button is="browser-action" className="extension-action" id={id} partition={partitionOf(profileId)} tab={tab === undefined ? undefined : String(tab)} alignment={alignment} />
}

/** Pins that don't fit wrap onto the clipped second line of `row`. */
function useHiddenPins(row: RefObject<HTMLElement | null>, pinKey: string): string[] {
  const [hidden, setHidden] = useState<string[]>([])
  useLayoutEffect(() => {
    const pins = row.current
    if (!pins) return
    const measure = () => {
      const bottom = pins.getBoundingClientRect().bottom
      const wrapped = [...pins.children].filter((pin) => pin.getBoundingClientRect().top >= bottom - 1).map((pin) => pin.id)
      setHidden((before) => (before.join() === wrapped.join() ? before : wrapped))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(pins)
    return () => observer.disconnect()
  }, [pinKey])
  return hidden
}

/** Windows, Linux with the toolbar: the buttons are in it, right of the page's middle, so popups grow towards it. */
export const actionAlignment = (state: AppState) => (state.settings.sidebarRight || showsToolbar(state) ? 'bottom left' : 'bottom right')

export function ExtensionBar({ state, profileId, tab }: { state: AppState; profileId: ID; tab?: number }) {
  const installed = state.extensions[profileId] ?? []
  const ready = useBrowserActions(partitionOf(profileId), installed.length > 0)
  const profile = state.profiles.find((candidate) => candidate.id === profileId)
  const pinRow = useRef<HTMLSpanElement>(null)
  const visiblePins = profile ? pinnedOf(profile, installed).filter((extension) => ready.has(extension.id)) : []
  const pinKey = `${profileId}:${visiblePins.map((extension) => extension.id).join(',')}`
  const hiddenPins = useHiddenPins(pinRow, pinKey)
  if (!profile || state.incognito) return null
  const updateWaits = installed.some((extension) => extension.update?.undecided)
  const notFitting = hiddenPins.length > 0 && `${hiddenPins.length} pinned ${hiddenPins.length === 1 ? "doesn't" : "don't"} fit`
  const news = [notFitting, updateWaits && 'an update is waiting'].filter(Boolean).join(', ')
  return (
    <>
      <span className="extension-pins" ref={pinRow}>
        {visiblePins.map((extension) => (
          <ExtensionButton key={extension.id} id={extension.id} profileId={profileId} tab={tab} alignment={actionAlignment(state)} />
        ))}
      </span>
      <button
        className="icon-btn extensions-button"
        aria-label={updateWaits ? 'Extensions: an update is waiting' : 'Extensions'}
        title={news ? `Extensions: ${news}` : 'Extensions'}
        onClick={withAnchor((anchor) => ({ type: 'extensionsPopover', profileId, anchor, hiddenPins }))}
      >
        <Icon name="puzzle" size={14} />
        {hiddenPins.length ? <span className="hidden-pins">+{hiddenPins.length}</span> : null}
        {updateWaits ? <span className="update-dot" /> : null}
      </button>
    </>
  )
}

export function DebuggerBars({ state }: { state: AppState }) {
  return (state.layout.debuggers ?? []).map(({ id, profileId, extensionId, extensionName, rect, fullscreen, background }) => {
    const view = background ? undefined : state.layout.views.find((entry) => entry.id === id)
    const flat = Boolean(view?.bar) || Boolean(fullscreen)
    const label = background
      ? `“${extensionName}” started debugging a background tab`
      : `“${extensionName}” started debugging this tab`
    return (
      <Fragment key={`debugger-${id}`}>
        {!background && !flat && view && !view.elsewhere && !state.live[id]?.problem ? (
          <div className="pane-card" style={{ left: rect.x, top: rect.y, width: rect.width, height: view.rect.y + view.rect.height - rect.y }} />
        ) : null}
        <div
          className={cx('pane-bar debugger-bar', flat && 'flat', background && !flat && 'standalone')}
          role="status"
          style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
        >
          <Icon name="shield" size={14} />
          <span className="debugger-label">{label}</span>
          <button
            className="debugger-cancel"
            onClick={() => dispatch(background ? { type: 'detachDebugger', profileId, extensionId } : { type: 'detachDebugger', id })}
          >
            Cancel
          </button>
        </div>
      </Fragment>
    )
  })
}

declare module 'react' {
  interface ButtonHTMLAttributes<T> {
    partition?: string
    tab?: string
    alignment?: string
  }
}
