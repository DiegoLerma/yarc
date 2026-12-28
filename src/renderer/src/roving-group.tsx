import { useLayoutEffect, useRef, type ComponentProps, type FocusEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { dispatch, isMac } from './api'

const ITEM = '[role=treeitem], [role=tab]'

function actLikeMouse(item: Element, type: 'click' | 'dblclick' | 'contextmenu'): void {
  const { x, y, width, height } = item.getBoundingClientRect()
  item.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x + width / 2, clientY: y + height / 2 }))
}

const folderAround = (item: Element | undefined) => item?.closest('[role=group]')?.previousElementSibling

/** One Tab stop, arrow keys inside. Its items are `tabIndex={-1}`: this gives one of them the Tab stop. */
export function RovingGroup({ role, ...rest }: ComponentProps<'div'> & { role: 'tree' | 'tablist' }) {
  const group = useRef<HTMLDivElement>(null)
  const keyboardAt = useRef(-1)
  const mouseGoesDown = useRef(false)
  const allItems = () => [...group.current!.querySelectorAll<HTMLElement>(ITEM)]

  const placeTabStop = () => {
    const items = allItems()
    const focused = items.find((item) => item === document.activeElement)
    if (focused) keyboardAt.current = items.indexOf(focused)
    const stop = focused ?? items.find((item) => item.ariaSelected === 'true') ?? items[0]
    for (const item of items) item.tabIndex = item === stop ? 0 : -1
  }

  useLayoutEffect(() => {
    const items = allItems()
    const focusedOneWentAway = document.activeElement === document.body
    if (focusedOneWentAway) items[Math.min(keyboardAt.current, items.length - 1)]?.focus({ preventScroll: true, focusVisible: true })
    placeTabStop()
  })

  const onMouseDown = () => {
    mouseGoesDown.current = true
    setTimeout(() => (mouseGoesDown.current = false))
  }

  const onFocus = (event: FocusEvent<HTMLElement>) => {
    if (!event.target.matches(ITEM)) return
    // Chromium starts no drag when the focus is refused while the button goes down.
    if (mouseGoesDown.current) setTimeout(() => event.target.blur())
    else placeTabStop()
  }

  const onBlur = (event: FocusEvent) => {
    const windowLostKeyboard = document.activeElement === event.target
    if (!windowLostKeyboard && !group.current?.contains(event.relatedTarget)) keyboardAt.current = -1
  }

  const onKeyDown = (event: KeyboardEvent) => {
    const items = allItems()
    const at = items.findIndex((item) => item === event.target)
    const item = items[at]
    if (!item || event.ctrlKey || event.metaKey || event.altKey) return
    const moveTo = (next: Element | null | undefined) => {
      event.preventDefault()
      if (next instanceof HTMLElement) next.focus({ focusVisible: true })
    }
    const act = (type: Parameters<typeof actLikeMouse>[1]) => {
      event.preventDefault()
      actLikeMouse(item, type)
    }
    const next = items[at + 1]
    const previous = items[at - 1]
    switch (event.key) {
      case 'ArrowDown':
        return moveTo(next)
      case 'ArrowUp':
        return moveTo(previous)
      case 'Home':
        return moveTo(items[0])
      case 'End':
        return moveTo(items.at(-1))
      case 'ArrowRight':
        if (item.ariaExpanded === 'false') return act('click')
        return moveTo(role === 'tablist' || folderAround(next) === item ? next : undefined)
      case 'ArrowLeft':
        if (item.ariaExpanded === 'true') return act('click')
        return moveTo(role === 'tablist' ? previous : folderAround(item))
      case 'Enter':
      case ' ':
        return act('click')
      case 'F2':
        return act('dblclick')
      case 'F10':
        // Chromium opens the menu by itself everywhere but on macOS.
        if (event.shiftKey && isMac) act('contextmenu')
    }
  }

  const onClick = (event: ReactMouseEvent) => {
    const item = (event.target as Element).closest(ITEM)
    const openedFolderByKey = event.detail === 0 && item?.hasAttribute('aria-expanded')
    if (item && !item.matches('button') && !openedFolderByKey) dispatch({ type: 'command', id: 'focusPage' })
  }

  return <div {...rest} role={role} ref={group} onMouseDown={onMouseDown} onFocus={onFocus} onBlur={onBlur} onKeyDown={onKeyDown} onClick={onClick} />
}
