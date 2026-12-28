import { memo, useEffect, useRef, type MouseEvent } from 'react'
import type { EditRequest } from '../../shared/ipc'
import { MAX_PANES, paneIds, splitRows } from '../../shared/split'
import { spaceItems, walkPinned } from '../../shared/tree'
import type { AppState, ID, LiveInfo, PinnedCanvas, PinnedNode, Space, TabItem } from '../../shared/types'
import { cx, dispatch, openMenu, withShortcut } from './api'
import { Favicon, Icon } from './icons'
import {
  DROP_CLASS,
  hasDragItem,
  hasDragTab,
  liveTabTitle,
  readDrag,
  RenameInput,
  rowDropPos,
  SplitPreview,
  spokenTab,
  StopSharing,
  startDrag,
  TabRename,
  TabRow,
  tabTooltip,
  useRowDrop,
  type DropHint,
  type OnDrop,
  type RowDrop
} from './sidebar-tab-row'

export { hasDragItem, hasDragTab, readDrag, type DropHint }

export interface Ctx {
  state: AppState
  space: Space
  edit: EditRequest | undefined
  setEdit: (edit: EditRequest | undefined) => void
  hint: DropHint | undefined
  setHint: (hint: DropHint | undefined) => void
  dragging: boolean
  dragTab: TabItem | undefined
  shownInClosedFolders: Set<ID | undefined>
}

function itemTitle(state: AppState, item: TabItem): string {
  return liveTabTitle(item, state.live[item.id]?.title)
}

export function findTab(state: AppState, space: Space, id: ID): TabItem | undefined {
  return spaceItems(state, space).find((tab) => tab.id === id)
}

export const FavoriteTile = memo(function FavoriteTile({
  item,
  live,
  active,
  dropPos,
  index,
  setHint,
  onDrop
}: {
  item: TabItem
  live: LiveInfo | undefined
  active: boolean
  dropPos: RowDrop | undefined
  index: number
  setHint: (hint: DropHint | undefined) => void
  onDrop: OnDrop
}) {
  const tile = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (active) tile.current?.scrollIntoView({ block: 'nearest', container: 'nearest' })
  }, [active])
  return (
    <div
      ref={tile}
      className={cx('favorite', active && 'active', live && 'live', dropPos && 'drop-into')}
      role="tab"
      tabIndex={-1}
      aria-selected={active}
      {...spokenTab(item, live)}
      title={tabTooltip(item, live)}
      draggable
      onDragStart={(event) => startDrag(event, item.id)}
      onDragEnter={(event) => {
        if (!hasDragTab(event)) return
        event.preventDefault()
        event.stopPropagation()
      }}
      onDragOver={(event) => {
        if (!hasDragTab(event)) return
        event.preventDefault()
        event.stopPropagation()
        const rect = event.currentTarget.getBoundingClientRect()
        setHint({ id: item.id, pos: event.clientX < rect.left + rect.width / 2 ? 'before' : 'after' })
      }}
      onDrop={(event) => {
        if (hasDragTab(event)) onDrop(event, { section: 'favorites', index: dropPos === 'after' ? index + 1 : index })
      }}
      onClick={() => dispatch({ type: 'activate', id: item.id })}
      onAuxClick={(event) => event.button === 1 && dispatch({ type: 'close', id: item.id })}
      onContextMenu={openMenu({ type: 'itemMenu', id: item.id })}
    >
      <Favicon url={item.url} favicon={live?.favicon ?? item.favicon} />
      <StopSharing id={item.id} live={live} />
    </div>
  )
})

export function PinnedList({ nodes, ctx, onDrop, folderId, closed }: { nodes: PinnedNode[]; ctx: Ctx; onDrop: OnDrop; folderId?: ID; closed?: boolean }) {
  return <SidebarList list={nodes} ctx={ctx} section="pinned" folderId={folderId} closed={closed} onDrop={onDrop} />
}

export function SidebarList({
  list,
  ctx,
  section,
  folderId,
  closed,
  onDrop
}: {
  list: (PinnedNode | TabItem)[]
  ctx: Ctx
  section: 'pinned' | 'today'
  folderId?: ID
  closed?: boolean
  onDrop: OnDrop
}) {
  const { state, space, edit, setEdit, hint, setHint, dragTab } = ctx
  const { rows, hidden } = splitRows(space.splits, list)
  const activeId = space.activeItemId
  const activeSplitIds = new Set<ID>()
  if (activeId) {
    for (const split of space.splits) {
      const ids = paneIds(split.root)
      if (ids.includes(activeId)) for (const id of ids) activeSplitIds.add(id)
    }
  }
  const dragLive = dragTab ? state.live[dragTab.id] : undefined
  return (
    <>
      {list.map((node, index) => {
        const ids = rows.get(node.id)
        if ('kind' in node && node.kind === 'folder') {
          if (closed) return <PinnedList key={node.id} nodes={node.children} ctx={ctx} folderId={node.id} closed onDrop={onDrop} />
          return <FolderRow key={node.id} node={node} ctx={ctx} index={index} parentId={folderId} onDrop={onDrop} />
        }
        if (closed && !(ids ?? [node.id]).some((id) => ctx.shownInClosedFolders.has(id))) return null
        if ('kind' in node && node.kind === 'canvas') return <CanvasRow key={node.id} node={node} ctx={ctx} index={index} folderId={folderId} onDrop={onDrop} />
        if (hidden.has(node.id)) return null
        if (!ids) {
          const dropPos = rowDropPos(hint, node.id)
          const splitting = (dropPos === 'split-left' || dropPos === 'split-right') && !!dragTab
          return (
            <TabRow
              key={node.id}
              item={node}
              live={state.live[node.id]}
              active={activeId === node.id}
              inSplit={activeSplitIds.has(node.id)}
              editing={edit?.kind === 'rename' && edit.id === node.id}
              closeHint={activeId === node.id ? withShortcut('Close Tab', 'closeTab') : 'Close Tab'}
              dropPos={dropPos}
              canSplitDrop={!!dragTab && dragTab.id !== node.id}
              dragTab={splitting ? dragTab : undefined}
              dragLive={splitting ? dragLive : undefined}
              section={section}
              folderId={folderId}
              index={index}
              setEdit={setEdit}
              setHint={setHint}
              onDrop={onDrop}
            />
          )
        }
        const last = Math.max(...ids.map((id) => list.findIndex((listed) => listed.id === id)))
        return <SplitRow key={`split-${node.id}`} ids={ids} ctx={ctx} section={section} folderId={folderId} index={index} after={last + 1} onDrop={onDrop} />
      })}
    </>
  )
}

function SplitRow({
  ids,
  ctx,
  section,
  folderId,
  index,
  after,
  onDrop
}: {
  ids: ID[]
  ctx: Ctx
  section: 'pinned' | 'today'
  folderId?: ID
  index: number
  after: number
  onDrop: OnDrop
}) {
  const { state, space, edit, setEdit, hint, setHint, dragTab } = ctx
  const items = ids.map((id) => findTab(state, space, id)).filter((item): item is TabItem => !!item)
  const key = ids[0]
  const rowHint = hint && 'id' in hint && hint.id === key ? hint : undefined
  const active = ids.includes(space.activeItemId ?? '')
  const canSplit = !!dragTab && (ids.includes(dragTab.id) || ids.length < MAX_PANES)
  const splitting = (rowHint?.pos === 'split-left' || rowHint?.pos === 'split-right') && rowHint.beside && dragTab
  const reordering = rowHint?.pos === 'before' || rowHint?.pos === 'after'

  return (
    <div
      className={cx('row split-row', active && 'active', (reordering || splitting) && rowHint && DROP_CLASS[rowHint.pos])}
      onDragOver={(event) => {
        event.preventDefault()
        event.stopPropagation()
        const rect = event.currentTarget.getBoundingClientRect()
        const offsetY = event.clientY - rect.top
        let next: DropHint = { id: key, pos: offsetY < rect.height / 2 ? 'before' : 'after' }
        if (canSplit && offsetY > rect.height * 0.25 && offsetY < rect.height * 0.75) {
          const halfWidth = rect.width / items.length
          const half = Math.min(items.length - 1, Math.max(0, Math.floor((event.clientX - rect.left) / halfWidth)))
          const left = event.clientX < rect.left + halfWidth * half + halfWidth / 2
          if (items[half].id !== dragTab?.id) next = { id: key, pos: left ? 'split-left' : 'split-right', beside: items[half].id }
        }
        if (!rowHint || rowHint.pos !== next.pos || rowHint.beside !== ('beside' in next ? next.beside : undefined)) setHint(next)
      }}
      onDrop={(event) => {
        if (splitting && rowHint?.beside && dragTab) {
          event.preventDefault()
          event.stopPropagation()
          setHint(undefined)
          dispatch({ type: 'placeInSplit', id: dragTab.id, target: rowHint.beside, side: rowHint.pos === 'split-left' ? 'left' : 'right' })
          return
        }
        const at = rowHint?.pos === 'after' ? after : index
        onDrop(event, section === 'pinned' ? { section, folderId, index: at } : { section, index: at })
      }}
    >
      {items.map((item, itemIndex) => {
        const live = state.live[item.id]
        const editing = edit?.kind === 'rename' && edit.id === item.id
        return (
          <span key={item.id} className="half-wrap">
            {itemIndex > 0 ? <span className="split-divider" /> : null}
            <span
              className={cx('half', space.activeItemId === item.id && 'focused', !live && 'unloaded')}
              role="treeitem"
              tabIndex={-1}
              aria-selected={space.activeItemId === item.id}
              {...spokenTab(item, live, true)}
              draggable={!editing}
              title={tabTooltip(item, live)}
              onDragStart={(event) => startDrag(event, item.id)}
              onClick={(event) => event.detail <= 1 && dispatch({ type: 'activate', id: item.id })}
              onDoubleClick={() => setEdit({ kind: 'rename', id: item.id })}
              onAuxClick={(event) => event.button === 1 && dispatch({ type: 'close', id: item.id })}
              onContextMenu={openMenu({ type: 'itemMenu', id: item.id })}
            >
              <Favicon url={item.url} favicon={live?.favicon ?? item.favicon} />
              {editing ? <TabRename item={item} title={itemTitle(state, item)} setEdit={setEdit} /> : <span className="title">{itemTitle(state, item)}</span>}
              <StopSharing id={item.id} live={live} />
            </span>
          </span>
        )
      })}
      {splitting && rowHint?.beside && dragTab ? (
        <SplitPreview liveById={state.live} items={items} beside={rowHint.beside} dragged={dragTab} side={rowHint.pos === 'split-left' ? 'left' : 'right'} />
      ) : null}
    </div>
  )
}

function FolderRow({ node, ctx, index, parentId, onDrop }: { node: Extract<PinnedNode, { kind: 'folder' }>; ctx: Ctx; index: number; parentId?: ID; onDrop: OnDrop }) {
  const pos = rowDropPos(ctx.hint, node.id)
  const { onDragEnter, onDragOver, cls } = useRowDrop(node.id, pos, ctx.setHint, 'into')
  const editing = ctx.edit?.kind === 'renameFolder' && ctx.edit.id === node.id
  const showsRows = node.open || [...walkPinned(node.children)].some((child) => ctx.shownInClosedFolders.has(child.id))
  return (
    <>
      <div
        className={cx('row folder', node.open && 'open', cls)}
        role="treeitem"
        tabIndex={-1}
        aria-expanded={node.open}
        draggable={!editing}
        onDragStart={(event) => startDrag(event, node.id, 'folder')}
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDrop={(event) =>
          onDrop(event, pos === 'into' ? { section: 'pinned', folderId: node.id, index: node.children.length } : { section: 'pinned', folderId: parentId, index: pos === 'after' ? index + 1 : index })
        }
        onClick={(event) => event.detail <= 1 && dispatch({ type: 'toggleFolder', id: node.id })}
        onDoubleClick={() => ctx.setEdit({ kind: 'renameFolder', id: node.id })}
        onContextMenu={openMenu({ type: 'folderMenu', id: node.id })}
        title={node.name}
      >
        <Icon name={node.live ? (node.open ? 'liveFolderOpen' : 'liveFolder') : node.open ? 'folderOpen' : 'folder'} />
        {editing ? (
          <RenameInput
            initial={node.name}
            onDone={(name) => {
              ctx.setEdit(undefined)
              if (name !== undefined) dispatch({ type: 'renameFolder', id: node.id, name })
            }}
          />
        ) : (
          <span className="title">{node.name}</span>
        )}
      </div>
      {showsRows ? (
        <div className="children" role="group">
          <PinnedList nodes={node.children} ctx={ctx} onDrop={onDrop} folderId={node.id} closed={!node.open} />
          {node.open && !node.live && !node.children.length ? (
            <div
              className="folder-note"
              onDragOver={(event) => {
                event.preventDefault()
                event.stopPropagation()
                if (pos !== 'into') ctx.setHint({ id: node.id, pos: 'into' })
              }}
              onDrop={(event) => onDrop(event, { section: 'pinned', folderId: node.id, index: 0 })}
            >
              Empty. Drag tabs here.
            </div>
          ) : null}
          {node.open && node.live && (node.liveError || !node.children.length) ? (
            <div className={cx('folder-note', node.liveError && 'error')} role="treeitem" tabIndex={-1} onClick={() => dispatch({ type: 'refreshLiveFolder', id: node.id })} title="Refresh">
              {node.liveError ?? 'Nothing here right now'}
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  )
}

function CanvasRow({ node, ctx, index, folderId, onDrop }: { node: PinnedCanvas; ctx: Ctx; index: number; folderId?: ID; onDrop: OnDrop }) {
  const pos = rowDropPos(ctx.hint, node.id)
  const { onDragEnter, onDragOver, cls } = useRowDrop(node.id, pos, ctx.setHint, undefined)
  const editing = ctx.edit?.kind === 'renameCanvas' && ctx.edit.id === node.id
  const active = ctx.space.activeItemId === node.id
  return (
    <div
      className={cx('row canvas', active && 'active', cls)}
      role="treeitem"
      tabIndex={-1}
      aria-selected={active}
      draggable={!editing}
      onDragStart={(event) => startDrag(event, node.id, 'canvas')}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDrop={(event) => onDrop(event, { section: 'pinned', folderId, index: pos === 'after' ? index + 1 : index })}
      onClick={(event: MouseEvent) => {
        if (event.detail > 1) return
        dispatch({ type: 'activate', id: node.id })
      }}
      onDoubleClick={() => ctx.setEdit({ kind: 'renameCanvas', id: node.id })}
      onContextMenu={openMenu({ type: 'canvasMenu', id: node.id })}
      title={node.name}
    >
      <span className="favicon-wrap">
        <Icon name="canvas" size={16} />
      </span>
      {editing ? (
        <RenameInput
          initial={node.name}
          onDone={(name) => {
            ctx.setEdit(undefined)
            if (name !== undefined) dispatch({ type: 'renameCanvas', id: node.id, name })
          }}
        />
      ) : (
        <span className="title">{node.name}</span>
      )}
    </div>
  )
}
