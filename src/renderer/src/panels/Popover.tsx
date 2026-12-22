import type { ReactNode } from 'react'
import type { Rect } from '../../../shared/types'
import './popover.css'

const GAP = 6
const EDGE = 8

export function Popover({ anchor, width: wantedWidth, sidebarRight, close, children }: { anchor: Rect; width: number; sidebarRight: boolean; close: () => void; children: ReactNode }) {
  const width = Math.min(wantedWidth, window.innerWidth - 2 * EDGE)
  const wanted = sidebarRight ? anchor.x + anchor.width - width : anchor.x
  const left = Math.max(EDGE, Math.min(wanted, window.innerWidth - width - EDGE))
  const top = anchor.y + anchor.height + GAP
  return (
    <>
      <div className="scrim clear" onMouseDown={close} />
      <div className="popover" style={{ left, top, width, maxHeight: window.innerHeight - top - EDGE }}>
        {children}
      </div>
    </>
  )
}
