import { memo, useEffect, useRef, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
import type { EditRequest } from '../../shared/ipc'
import { MAX_PANES, paneIds, splitRows } from '../../shared/split'
import { spaceItems, walkPinned } from '../../shared/tree'
import type { AppState, ID, LiveInfo, PinnedCanvas, PinnedNode, Space, TabGroup, TabItem } from '../../shared/types'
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
  todayGroupId,
  indexOffset = 0,
  closed,
  onDrop
}: {
  list: (PinnedNode | TabItem)[]
  ctx: Ctx
  section: 'pinned' | 'today'
  folderId?: ID
  todayGroupId?: ID
  indexOffset?: number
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
  const groupsById = section === 'today' && !todayGroupId && space.groups?.length ? new Map(space.groups.map((group) => [group.id, group])) : undefined

  const rendered: ReactNode[] = []
  for (let index = 0; index < list.length; index++) {
    const node = list[index]
    if (groupsById && !('kind' in node) && node.groupId) {
      const group = groupsById.get(node.groupId)
      if (group) {
        const start = index
        const members: TabItem[] = [node]
        while (index + 1 < list.length) {
          const candidate = list[index + 1]
          if ('kind' in candidate || candidate.groupId !== group.id) break
          members.push(candidate)
          index++
        }
        rendered.push(<TabGroupSection key={`group-${group.id}`} group={group} items={members} startIndex={indexOffset + start} ctx={ctx} onDrop={onDrop} />)
        continue
      }
    }
    const ids = rows.get(node.id)
    const realIndex = indexOffset + index
    if ('kind' in node && node.kind === 'folder') {
      if (closed) rendered.push(<PinnedList key={node.id} nodes={node.children} ctx={ctx} folderId={node.id} closed onDrop={onDrop} />)
      else rendered.push(<FolderRow key={node.id} node={node} ctx={ctx} index={realIndex} parentId={folderId} onDrop={onDrop} />)
      continue
    }
    if (closed && !(ids ?? [node.id]).some((id) => ctx.shownInClosedFolders.has(id) || (todayGroupId !== undefined && activeSplitIds.has(id)))) continue
    if ('kind' in node && node.kind === 'canvas') {
      rendered.push(<CanvasRow key={node.id} node={node} ctx={ctx} index={realIndex} folderId={folderId} onDrop={onDrop} />)
      continue
    }
    if (hidden.has(node.id)) continue
    if (!ids) {
      const dropPos = rowDropPos(hint, node.id)
      const splitting = (dropPos === 'split-left' || dropPos === 'split-right') && !!dragTab
      rendered.push(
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
          todayGroupId={todayGroupId}
          index={realIndex}
          setEdit={setEdit}
          setHint={setHint}
          onDrop={onDrop}
        />
      )
      continue
    }
    const last = Math.max(...ids.map((id) => list.findIndex((listed) => listed.id === id)))
    rendered.push(
      <SplitRow
        key={`split-${node.id}`}
        ids={ids}
        ctx={ctx}
        section={section}
        folderId={folderId}
        todayGroupId={todayGroupId}
        index={realIndex}
        after={indexOffset + last + 1}
        onDrop={onDrop}
      />
    )
  }
  return <>{rendered}</>
}

function TabGroupSection({
  group,
  items,
  startIndex,
  ctx,
  onDrop
}: {
  group: TabGroup
  items: TabItem[]
  startIndex: number
  ctx: Ctx
  onDrop: OnDrop
}) {
  const pos = rowDropPos(ctx.hint, group.id)
  const { onDragOver, cls } = useRowDrop(group.id, pos, ctx.setHint, undefined)
  const lastIndex = startIndex + items.length - 1
  const activeSplitIds = new Set<ID>()
  if (ctx.space.activeItemId) {
    for (const split of ctx.space.splits) {
      const ids = paneIds(split.root)
      if (ids.includes(ctx.space.activeItemId)) for (const id of ids) activeSplitIds.add(id)
    }
  }
  const showsRows = !group.collapsed || items.some((item) => ctx.shownInClosedFolders.has(item.id) || activeSplitIds.has(item.id))
  const label = group.title || 'Tab group'
  const countText = items.length === 1 ? '1 tab' : `${items.length} tabs`
  const groupStyle = { '--group-color': `var(--tab-group-${group.color})` } as CSSProperties

  const dropIndexInChildren = (container: HTMLElement, clientY: number): number => {
    const rows = [...container.querySelectorAll<HTMLElement>(':scope > .row')]
    if (rows.length !== items.length) return lastIndex + 1
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
      const rect = rows[rowIndex].getBoundingClientRect()
      if (clientY < rect.top + rect.height / 2) return startIndex + rowIndex
    }
    return lastIndex + 1
  }

  return (
    <>
      <div
        className={cx('row tab-group', !group.collapsed && 'open', cls)}
        data-tab-group-id={group.id}
        data-group-color={group.color}
        style={groupStyle}
        role="treeitem"
        tabIndex={-1}
        aria-expanded={!group.collapsed}
        aria-label={`${label}, ${countText}`}
        onDragOver={onDragOver}
        onDrop={(event) => {
          if (pos === 'before') {
            onDrop(event, { section: 'today', index: startIndex })
            return
          }
          if (ctx.dragTab?.groupId === group.id) {
            onDrop(event, { section: 'today', index: startIndex, groupId: group.id })
            return
          }
          onDrop(event, { section: 'today', index: lastIndex + 1 })
        }}
        onClick={(event) => event.detail <= 1 && dispatch({ type: 'toggleTabGroup', id: group.id })}
        onContextMenu={openMenu({ type: 'tabGroupMenu', id: group.id })}
        title={`${label} (${countText})`}
      >
        <span className="tab-group-chevron" aria-hidden="true">
          <Icon name="chevron" size={12} />
        </span>
        <span className="tab-group-dot" aria-hidden="true" />
        <span className={cx('title', !group.title && 'unnamed')}>{label}</span>
        {group.collapsed ? <span className="tab-group-count">{items.length}</span> : null}
        <button
          className="icon-btn tab-group-action"
          tabIndex={-1}
          title="Group options"
          onClick={(event) => {
            event.stopPropagation()
            const rect = event.currentTarget.getBoundingClientRect()
            dispatch({ type: 'tabGroupMenu', id: group.id, x: rect.left, y: rect.bottom })
          }}
        >
          <Icon name="more" size={14} />
        </button>
        <button
          className="icon-btn close"
          tabIndex={-1}
          title="Close Group"
          onClick={(event) => {
            event.stopPropagation()
            dispatch({ type: 'closeTabGroup', id: group.id })
          }}
        >
          <Icon name="x" size={14} />
        </button>
      </div>
      {showsRows ? (
        <div
          className="children tab-group-children"
          role="group"
          data-group-color={group.color}
          style={groupStyle}
          onDragOver={(event) => {
            event.preventDefault()
            event.stopPropagation()
          }}
          onDrop={(event) => {
            if (ctx.dragTab?.groupId === group.id) {
              onDrop(event, { section: 'today', index: dropIndexInChildren(event.currentTarget, event.clientY), groupId: group.id })
            } else {
              onDrop(event, { section: 'today', index: lastIndex + 1 })
            }
          }}
        >
          <SidebarList list={items} ctx={ctx} section="today" todayGroupId={group.id} indexOffset={startIndex} closed={group.collapsed} onDrop={onDrop} />
        </div>
      ) : null}
    </>
  )
}

function SplitRow({
  ids,
  ctx,
  section,
  folderId,
  todayGroupId,
  index,
  after,
  onDrop
}: {
  ids: ID[]
  ctx: Ctx
  section: 'pinned' | 'today'
  folderId?: ID
  todayGroupId?: ID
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
        onDrop(
          event,
          section === 'pinned'
            ? { section, folderId, index: at }
            : { section, index: at, ...(todayGroupId ? { groupId: todayGroupId } : {}) }
        )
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
  const { onDragOver, cls } = useRowDrop(node.id, pos, ctx.setHint, 'into')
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
  const { onDragOver, cls } = useRowDrop(node.id, pos, ctx.setHint, undefined)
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
