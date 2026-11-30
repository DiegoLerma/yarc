import { useEffect, useRef, useState } from 'react'
import type { ZapPick } from '../../../shared/bend-views'
import { ZAP_MODES, type BendZap as Zap, type ZapMode } from '../../../shared/bends'
import type { Rect } from '../../../shared/types'
import { arc } from '../api'
import { Icon } from '../icons'
import type { BendEdit } from './BendEditor'
import './bend-zap.css'

const MODE_LABELS: Record<ZapMode, string> = { hide: 'Hide', blur: 'Blur', dim: 'Dim' }
const RESTYLE = 'restyle'

const day = (time: number): string => new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

function ZapRow({ zap, edit }: { zap: Zap; edit: BendEdit }) {
  const { bend, editing, change, show } = edit
  const name = zap.label || zap.selector
  const count = editing.zapCounts[zap.selector]
  const others = bend.zaps.filter((other) => other !== zap)
  const remove = () => change({ zaps: others })
  if (count === 0) {
    const since = editing.lostSince[zap.selector]
    return (
      <div className="bend-zap lost" data-selector={zap.selector}>
        <span className="bend-warning" role="img" aria-label="Needs attention">
          <Icon name="warning" />
        </span>
        <div className="bend-zap-text">
          <span>{name}</span>
          <span className="bend-sub">{since ? `Not found here since ${day(since)}` : 'Not found here'}</span>
        </div>
        <button className="btn small" onClick={() => show({ tab: 'zap', picking: true, repick: zap.selector })}>
          Pick again
        </button>
        <button className="icon-btn" title={`Remove ${name}`} onClick={remove}>
          <Icon name="x" />
        </button>
      </div>
    )
  }
  return (
    <div className="bend-zap" data-selector={zap.selector}>
      <div className="bend-zap-text">
        <span>{name}</span>
        <code>
          {zap.selector}
          {count !== undefined && ` · ${count} here`}
        </code>
      </div>
      <span className="bend-select small">
        <select aria-label={`What happens to ${name}`} value={zap.mode} onChange={(event) => change({ zaps: bend.zaps.map((other) => (other === zap ? { ...zap, mode: event.target.value as ZapMode } : other)) })}>
          {ZAP_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {MODE_LABELS[mode]}
            </option>
          ))}
        </select>
        <Icon name="down" size={12} stroke={2.2} />
      </span>
      <button className="icon-btn" title={`Bring ${name} back`} onClick={remove}>
        <Icon name="x" />
      </button>
    </div>
  )
}

export function BendZap({ edit }: { edit: BendEdit }) {
  const { bend, mode, show } = edit
  return (
    <>
      <button className="bend-pick-button" aria-pressed={!!mode.picking} onClick={() => show({ picking: !mode.picking, repick: undefined })}>
        <Icon name="target" />
        {mode.picking ? 'Picking on the page' : 'Pick on the Page'}
      </button>
      <span className="bend-sub">{mode.picking ? 'Click to zap. Scroll to take in more or less. Esc stops.' : 'Point at anything on the page to hide, blur or dim it.'}</span>
      {bend.zaps.length > 0 && (
        <div className="bend-zaps">
          <span className="bend-label">Zapped on this site</span>
          {bend.zaps.map((zap) => (
            <ZapRow key={zap.selector} zap={zap} edit={edit} />
          ))}
        </div>
      )}
    </>
  )
}

export function ZapPicker({ edit, page }: { edit: BendEdit; page: Rect }) {
  const { bend, editing, mode, show, change, tell } = edit
  const [hovered, setHovered] = useState<ZapPick>()
  const [chosen, setChosen] = useState<ZapPick>()
  const depth = useRef(0)
  const pointer = useRef({ x: 0, y: 0 })
  const asking = useRef(false)
  const forStyles = mode.repick === RESTYLE

  const ask = () => {
    if (asking.current) return
    asking.current = true
    const asked = { ...pointer.current, depth: depth.current }
    void arc.bendPick(asked.x, asked.y, asked.depth).then((pick) => {
      asking.current = false
      setHovered(pick)
      const movedSince = asked.x !== pointer.current.x || asked.y !== pointer.current.y || asked.depth !== depth.current
      if (movedSince) ask()
    })
  }

  useEffect(() => {
    const whereTheLostZapsElementIsNow = mode.repick ? editing.lostFoundAt[mode.repick] : undefined
    if (whereTheLostZapsElementIsNow) void arc.bendPick(whereTheLostZapsElementIsNow.x, whereTheLostZapsElementIsNow.y, 0).then(setChosen)
  }, [])

  const restyle = (pick: ZapPick) => {
    change({ css: `${bend.css.trimEnd()}${bend.css.trim() ? '\n\n' : ''}${pick.candidates[0].selector} {\n  \n}\n` })
    show({ tab: 'code', picking: false, repick: undefined })
  }
  const zap = (pick: ZapPick, selector: string, zapMode: ZapMode) => {
    tell({ op: 'zap', id: bend.id, selector, mode: zapMode, label: pick.label, anchors: pick.anchors, replaces: mode.repick })
    setChosen(undefined)
    setHovered(undefined)
    if (mode.repick) show({ picking: false, repick: undefined })
  }
  const shown = chosen ?? hovered
  const first = chosen?.candidates[0]
  return (
    <div
      className="bend-picker"
      style={{ left: page.x, top: page.y, width: page.width, height: page.height }}
      onMouseMove={(event) => {
        if (chosen) return
        const box = event.currentTarget.getBoundingClientRect()
        pointer.current = { x: event.clientX - box.left, y: event.clientY - box.top }
        ask()
      }}
      onWheel={(event) => {
        if (chosen) return
        depth.current = Math.max(0, depth.current + (event.deltaY > 0 ? 1 : -1))
        ask()
      }}
      onClick={(event) => {
        if (chosen) return setChosen(undefined)
        const box = event.currentTarget.getBoundingClientRect()
        void arc.bendPick(event.clientX - box.left, event.clientY - box.top, depth.current).then((pick) => (pick && forStyles ? restyle(pick) : setChosen(pick)))
      }}
    >
      {shown && <div className="bend-picked" style={{ left: shown.box.x, top: shown.box.y, width: shown.box.width, height: shown.box.height }} />}
      {chosen && first && (
        <div className="bend-pick-chip" style={{ left: Math.max(4, Math.min(chosen.box.x, page.width - 380)), top: Math.min(chosen.box.y + chosen.box.height + 8, page.height - 44) }} onClick={(event) => event.stopPropagation()}>
          <button className="go" onClick={() => zap(chosen, first.selector, 'hide')}>
            Zap
          </button>
          {chosen.alike && <button onClick={() => zap(chosen, chosen.alike!.selector, 'hide')}>Zap all {chosen.alike.count} like this</button>}
          <button onClick={() => zap(chosen, first.selector, 'blur')}>Blur</button>
          <button onClick={() => restyle(chosen)}>Restyle…</button>
          <span className="bend-pick-line" />
          <code>{first.selector}</code>
        </div>
      )}
    </div>
  )
}

export const PICK_FOR_STYLES = RESTYLE
