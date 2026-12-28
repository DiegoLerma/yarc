import type { Rectangle } from 'electron'

export const FLOAT_WIDTH = 320
export const FLOAT_MIN_WIDTH = 200
const INSET = 12

export function videoRatio(width: number, height: number): number {
  if (!(width > 0 && height > 0)) return 16 / 9
  return Math.min(3, Math.max(0.5, width / height))
}

const holds = (outer: Rectangle, inner: Rectangle): boolean =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height

/** `last`: where the user left the player. Outside the window only if that was. */
export function floatingBounds({ win, area, ratio, sidebarRight, last }: { win: Rectangle; area: Rectangle; ratio: number; sidebarRight: boolean; last?: Rectangle }): Rectangle {
  const staysInWindow = !last || holds(win, last)
  const tallest = staysInWindow ? Math.min(area.height, win.height - 2 * INSET) : area.height
  const width = Math.round(Math.min(Math.max(FLOAT_MIN_WIDTH, last?.width ?? FLOAT_WIDTH), area.width, tallest * ratio))
  const height = Math.round(width / ratio)
  const windowBottom = win.y + win.height
  const { x, y } = last ?? { x: sidebarRight ? win.x + win.width - INSET - width : win.x + INSET, y: windowBottom - INSET - height }
  const lowest = staysInWindow ? windowBottom - height : Infinity
  return {
    x: Math.min(Math.max(x, area.x), area.x + area.width - width),
    y: Math.min(Math.max(Math.min(y, lowest), area.y), area.y + area.height - height),
    width,
    height
  }
}
