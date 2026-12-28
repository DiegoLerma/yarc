import { useLayoutEffect, useRef, useState, type DragEvent, type WheelEvent } from 'react'
import type { ID } from '../../shared/types'
import { cx, dispatch, motionReduced, openMenu } from './api'
import { Icon } from './icons'
import { RovingGroup } from './roving-group'
import { readDrag, type Ctx } from './sidebar-tree'

const DRAG_SPACE_TYPE = 'application/x-arc-space'

export const hasDragSpace = (event: DragEvent): boolean => event.dataTransfer.types.includes(DRAG_SPACE_TYPE)

function gapNearestPointer(event: DragEvent): number {
  const iconsBefore = [...event.currentTarget.children].filter((icon) => {
    const { left, width } = icon.getBoundingClientRect()
    return left + width / 2 < event.clientX
  })
  return iconsBefore.length
}

function scrollSideways(event: WheelEvent): void {
  const row = event.currentTarget
  if (row.scrollWidth <= row.clientWidth) return
  event.stopPropagation()
  if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) row.scrollLeft += event.deltaY
}

export function SpaceIcons({ ctx }: { ctx: Ctx }) {
  const { state, space: currentSpace, hint, setHint, dragging } = ctx
  const { spaces, settings } = state
  const [lifted, setLifted] = useState<ID>()
  const [dropGap, setDropGap] = useState<number>()
  const currentIcon = useRef<HTMLButtonElement>(null)
  const drawn = useRef(false)

  useLayoutEffect(() => {
    currentIcon.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: drawn.current && !motionReduced() ? 'smooth' : 'instant' })
    drawn.current = true
  }, [currentSpace.id, spaces.indexOf(currentSpace), settings.sidebarWidth])

  const indexNow = (id: ID) => spaces.findIndex((space) => space.id === id)

  const showDropLine = (event: DragEvent) => {
    if (!hasDragSpace(event)) return
    event.preventDefault()
    const gap = gapNearestPointer(event)
    const besideItself = lifted && [gap - 1, gap].includes(indexNow(lifted))
    setDropGap(besideItself ? undefined : gap)
  }

  const dropSpace = (event: DragEvent) => {
    const id = event.dataTransfer.getData(DRAG_SPACE_TYPE)
    if (!id) return
    event.preventDefault()
    setDropGap(undefined)
    const gap = gapNearestPointer(event)
    dispatch({ type: 'moveSpace', id, index: gap > indexNow(id) ? gap - 1 : gap })
  }

  return (
    <RovingGroup
      role="tablist"
      aria-label="Spaces"
      className="spaces"
      onWheel={scrollSideways}
      onDragOver={showDropLine}
      onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setDropGap(undefined)}
      onDrop={dropSpace}
    >
      {spaces.map((space, index) => {
        const current = space.id === currentSpace.id
        const over = dragging && hint && 'section' in hint && hint.section === `space:${space.id}`
        const lineAfter = index === spaces.length - 1 && dropGap === spaces.length
        return (
          <button
            key={space.id}
            ref={current ? currentIcon : undefined}
            className={cx('space-dot', current && 'active', over && 'drop-into', space.id === lifted && 'lifted', dropGap === index && 'drop-before', lineAfter && 'drop-after')}
            title={space.name}
            role="tab"
            tabIndex={-1}
            aria-selected={current}
            aria-label={space.name}
            draggable
            onDragStart={(event) => {
              event.dataTransfer.setData(DRAG_SPACE_TYPE, space.id)
              event.dataTransfer.effectAllowed = 'move'
            }}
            // Chromium takes the picture that follows the pointer after dragstart: dimmed there, the picture would be too.
            onDrag={() => setLifted(space.id)}
            onDragEnd={() => {
              setLifted(undefined)
              setDropGap(undefined)
            }}
            onClick={(event) => event.detail <= 1 && dispatch({ type: 'clickSpaceIcon', id: space.id, x: event.clientX, y: event.clientY })}
            onContextMenu={openMenu({ type: 'spaceMenu', id: space.id })}
            onDragOver={(event) => {
              if (hasDragSpace(event)) return
              event.preventDefault()
              setHint({ section: `space:${space.id}` })
            }}
            onDrop={(event) => {
              if (hasDragSpace(event)) return
              event.preventDefault()
              const id = readDrag(event)
              setHint(undefined)
              if (id) dispatch({ type: 'moveToSpace', id, spaceId: space.id })
            }}
          >
            {space.emoji || <span className="dot" style={{ background: space.color }} />}
            {space.agentAccess && settings.agentControl && (
              <span className="space-agent" title="AI apps can read this space">
                <Icon name="sparkle" size={9} stroke={2} />
              </span>
            )}
          </button>
        )
      })}
    </RovingGroup>
  )
}
