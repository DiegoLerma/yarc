import { memo, useEffect, useRef, type DragEvent, type MouseEvent, type ReactNode } from 'react'
import type { DropTarget } from '../../shared/actions'
import type { EditRequest } from '../../shared/ipc'
import { isAwayFromSaved, tabTitle } from '../../shared/tree'
import type { ID, LiveInfo, PinnedNode, TabItem } from '../../shared/types'
import { arc, cx, dispatch, displayHost, openMenu, withAnchor } from './api'
import { Favicon, Icon } from './icons'

const DRAG_TYPE = 'application/x-arc-item'
const DRAG_TAB_TYPE = 'application/x-arc-tab'

export type RowDrop = 'before' | 'after' | 'into' | 'split-left' | 'split-right'

export const DROP_CLASS: Record<RowDrop, string> = {
  before: 'drop-before',
  after: 'drop-after',
  into: 'drop-into',
  'split-left': 'drop-split',
  'split-right': 'drop-split'
}

export type DropHint = { id: string; pos: RowDrop; beside?: ID } | { section: 'favorites' | 'pinned' | 'today' | 'today-top' | `space:${string}` }

export type OnDrop = (event: DragEvent, to: DropTarget) => void

export function liveTabTitle(item: TabItem, liveTitle?: string): string {
  return tabTitle(item, liveTitle) || displayHost(item.url)
}

export function spokenTab(item: TabItem, live: LiveInfo | undefined, inSplit = false) {
  const marks = [
    live?.loading && 'loading',
    live?.muted ? 'muted' : live?.audible && 'playing sound',
    inSplit && 'in Split View',
    live?.agent && 'an AI app is reading it',
    live?.sharedWith && `shared with ${live.sharedWith}`,
    live?.aiListed && 'listed as written by AI'
  ]
  return { 'aria-label': [liveTabTitle(item, live?.title), ...marks].filter(Boolean).join(', '), 'aria-description': displayHost(live?.url ?? item.url) }
}

export function tabTooltip(item: TabItem, live: LiveInfo | undefined): string {
  const title = liveTabTitle(item, live?.title)
  const address = live?.address ?? item.url
  return title === address || !address ? title : `${title}\n${address}`
}

export function hasDragItem(event: DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes(DRAG_TYPE)
}

export function hasDragTab(event: DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes(DRAG_TAB_TYPE)
}

export function readDrag(event: DragEvent): string | undefined {
  return event.dataTransfer.getData(DRAG_TYPE) || undefined
}

export function startDrag(event: DragEvent, id: string, kind: PinnedNode['kind'] = 'tab'): void {
  event.dataTransfer.setData(DRAG_TYPE, id)
  if (kind === 'tab') event.dataTransfer.setData(DRAG_TAB_TYPE, '1')
  event.dataTransfer.effectAllowed = 'move'
}

export const rowDropPos = (hint: DropHint | undefined, id: ID): RowDrop | undefined => (hint && 'id' in hint && hint.id === id ? hint.pos : undefined)

export function dropPosAt(event: DragEvent, middle: 'into' | 'split' | undefined, canSplit: boolean): RowDrop {
  const rect = event.currentTarget.getBoundingClientRect()
  const offsetY = event.clientY - rect.top
  let next: RowDrop = offsetY < rect.height / 2 ? 'before' : 'after'
  if (middle === 'into' && offsetY > rect.height * 0.3 && offsetY < rect.height * 0.7) next = 'into'
  if (canSplit && offsetY > rect.height * 0.25 && offsetY < rect.height * 0.75) next = event.clientX < rect.left + rect.width / 2 ? 'split-left' : 'split-right'
  return next
}

export function useRowDrop(id: ID, pos: RowDrop | undefined, setHint: (hint: DropHint | undefined) => void, middle: 'into' | 'split' | undefined, canSplit = false) {
  const onDrag = (event: DragEvent) => {
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    const next = dropPosAt(event, middle, canSplit)
    if (pos !== next) setHint({ id, pos: next })
  }
  return { onDragEnter: onDrag, onDragOver: onDrag, cls: pos && DROP_CLASS[pos] }
}

export function SplitPreview({ liveById, items, beside, dragged, side }: { liveById: Record<ID, LiveInfo | undefined>; items: TabItem[]; beside: ID; dragged: TabItem; side: 'left' | 'right' }) {
  const shown = items.filter((item) => item.id !== dragged.id)
  const at = shown.findIndex((item) => item.id === beside) + (side === 'right' ? 1 : 0)
  shown.splice(at, 0, dragged)
  return (
    <span className="split-preview">
      {shown.map((item, index) => {
        const live = liveById[item.id]
        return (
          <span key={item.id} className="half-wrap">
            {index > 0 ? <span className="split-divider" /> : null}
            <span className={cx('half', item === dragged && 'incoming')}>
              <Favicon url={item.url} favicon={live?.favicon ?? item.favicon} />
              <span className="title">{liveTabTitle(item, live?.title)}</span>
            </span>
          </span>
        )
      })}
    </span>
  )
}

function takeKeyboardFromPage(onLost: () => void): () => void {
  let stopListening: (() => void) | undefined
  let mounted = true
  void arc.focus().then(() => {
    if (mounted) stopListening = arc.onBlur(onLost)
  })
  return () => {
    mounted = false
    stopListening?.()
  }
}

export function RenameInput({ initial, onDone }: { initial: string; onDone: (value: string | undefined) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
    return takeKeyboardFromPage(() => ref.current?.blur())
  }, [])
  const finish = (value: string | undefined) => onDone(value === initial ? undefined : value)
  return (
    <input
      ref={ref}
      className="rename"
      aria-label="Name"
      defaultValue={initial}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Enter') finish(event.currentTarget.value)
        if (event.key === 'Escape') finish(undefined)
      }}
      onBlur={(event) => finish(event.currentTarget.value)}
    />
  )
}

export function TabRename({ item, title, setEdit }: { item: TabItem; title: string; setEdit: (edit: EditRequest | undefined) => void }) {
  return (
    <RenameInput
      initial={title}
      onDone={(newTitle) => {
        setEdit(undefined)
        if (newTitle !== undefined) dispatch({ type: 'rename', id: item.id, title: newTitle })
      }}
    />
  )
}

export function StopSharing({ id, live }: { id: ID; live: LiveInfo | undefined }) {
  if (!live?.sharedWith) return null
  return (
    <button
      className="icon-btn stop-sharing"
      tabIndex={-1}
      title={`Stop Sharing with ${live.sharedWith}`}
      onClick={(event) => {
        event.stopPropagation()
        dispatch({ type: 'stopSharing', id })
      }}
    >
      <Icon name="screen" size={14} />
    </button>
  )
}

export const TabRow = memo(function TabRow({
  item,
  live,
  active,
  inSplit,
  detached,
  editing,
  closeHint,
  dropPos,
  canSplitDrop,
  dragTab,
  dragLive,
  section,
  folderId,
  index,
  setEdit,
  setHint,
  onDrop
}: {
  item: TabItem
  live: LiveInfo | undefined
  active: boolean
  inSplit: boolean
  detached?: boolean
  editing: boolean
  closeHint: string
  dropPos: RowDrop | undefined
  canSplitDrop: boolean
  dragTab: TabItem | undefined
  dragLive: LiveInfo | undefined
  section: 'pinned' | 'today'
  folderId?: ID
  index: number
  setEdit: (edit: EditRequest | undefined) => void
  setHint: (hint: DropHint | undefined) => void
  onDrop: OnDrop
}) {
  const away = section === 'pinned' && isAwayFromSaved(item, live?.address)
  const { onDragEnter, onDragOver, cls } = useRowDrop(item.id, dropPos, setHint, 'split', canSplitDrop)
  const title = liveTabTitle(item, live?.title)

  let status: ReactNode = null
  if (live?.loading && !live.audible) status = <span className="spinner" />
  else if (live?.audible || live?.muted)
    status = (
      <button
        className="icon-btn audio"
        tabIndex={-1}
        onClick={(event) => {
          event.stopPropagation()
          dispatch({ type: 'mute', id: item.id })
        }}
        title={live.muted ? 'Unmute' : 'Mute'}
      >
        <Icon name={live.muted ? 'muted' : 'speaker'} size={14} />
      </button>
    )

  return (
    <div
      className={cx('row', active && 'active', inSplit && 'in-split', detached && 'detached', !live && 'unloaded', cls)}
      role="treeitem"
      tabIndex={-1}
      aria-selected={active}
      {...spokenTab(item, live, inSplit)}
      data-drop-index={index}
      draggable={!editing && !detached}
      onDragStart={(event) => startDrag(event, item.id)}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDrop={(event) => {
        const finalPos = dropPosAt(event, 'split', canSplitDrop)
        if ((finalPos === 'split-left' || finalPos === 'split-right') && dragTab) {
          event.preventDefault()
          event.stopPropagation()
          setHint(undefined)
          dispatch({ type: 'placeInSplit', id: dragTab.id, target: item.id, side: finalPos === 'split-left' ? 'left' : 'right' })
          return
        }
        onDrop(event, section === 'pinned' ? { section, folderId, index: finalPos === 'after' ? index + 1 : index } : { section, index: finalPos === 'after' ? index + 1 : index })
      }}
      onClick={(event: MouseEvent) => {
        // A double-click's second click starts a rename; activating again would give the page the keyboard.
        if (event.detail > 1) return
        if (event.shiftKey && !active && !detached) dispatch({ type: 'splitWith', id: item.id })
        else dispatch({ type: 'activate', id: item.id })
      }}
      onAuxClick={(event) => !detached && event.button === 1 && dispatch({ type: 'close', id: item.id })}
      onDoubleClick={() => !detached && setEdit({ kind: 'rename', id: item.id })}
      onContextMenu={openMenu({ type: 'itemMenu', id: item.id })}
      title={detached ? `${tabTooltip(item, live)} — Open in Blank Window` : tabTooltip(item, live)}
    >
      <span className={cx('favicon-wrap', away && 'away')}>
        <Favicon url={item.url} favicon={live?.favicon ?? item.favicon} />
        {live?.aiListed ? (
          <button
            className="ai-badge"
            tabIndex={-1}
            title="Listed as written by AI"
            onClick={withAnchor((anchor) => ({ type: 'aiHintsPopover', id: item.id, anchor }))}
          >
            AI
          </button>
        ) : null}
        {away ? (
          <button
            className="reset"
            tabIndex={-1}
            title="Back to Pinned URL"
            onClick={(event) => {
              event.stopPropagation()
              dispatch({ type: 'resetToSaved', id: item.id })
            }}
          >
            <Icon name="reset" size={12} />
          </button>
        ) : null}
      </span>
      {editing ? (
        <TabRename item={item} title={title} setEdit={setEdit} />
      ) : (
        <span className="title">
          {away ? <span className="slash">/</span> : null}
          {title}
        </span>
      )}
      {live?.agent && (
        <span className="agent-mark" title="An AI app is reading this tab">
          <Icon name="sparkle" size={13} />
        </span>
      )}
      <StopSharing id={item.id} live={live} />
      {status}
      {(dropPos === 'split-left' || dropPos === 'split-right') && dragTab ? (
        <SplitPreview liveById={{ [item.id]: live, [dragTab.id]: dragLive }} items={[item]} beside={item.id} dragged={dragTab} side={dropPos === 'split-left' ? 'left' : 'right'} />
      ) : null}
      {detached ? (
        <button
          type="button"
          className="icon-btn detached-mark"
          tabIndex={-1}
          title="Open in Blank Window — click to focus"
          aria-label={`Focus ${title} in Blank Window`}
          onClick={(event) => {
            event.stopPropagation()
            dispatch({ type: 'activate', id: item.id })
          }}
        >
          <Icon name="external" size={12} />
        </button>
      ) : (
        <button
          className="icon-btn close"
          tabIndex={-1}
          title={section === 'today' && !item.savedUrl ? closeHint : 'Close (keep in sidebar)'}
          onClick={(event) => {
            event.stopPropagation()
            dispatch({ type: 'close', id: item.id })
          }}
        >
          <Icon name={section === 'today' && !item.savedUrl ? 'x' : 'minus'} size={14} />
        </button>
      )}
    </div>
  )
})
