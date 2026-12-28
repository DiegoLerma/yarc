import { useLayoutEffect, useRef, useState } from 'react'
import type { TabItem } from '../../shared/types'
import { cx, dispatch } from './api'
import { Favicon, Icon } from './icons'
import { liveTabTitle, spokenTab, tabTooltip } from './sidebar-tab-row'
import './put-away-line.css'

/** At the end of Today: the tabs YARC archived by itself, one click away. */
export function PutAwayLine({ tabs }: { tabs: TabItem[] }) {
  const [open, setOpen] = useState(false)
  const line = useRef<HTMLDivElement>(null)
  const label = `${tabs.length === 1 ? '1 tab' : `${tabs.length} tabs`} put away`
  useLayoutEffect(() => {
    if (open) line.current?.scrollIntoView({ block: 'nearest', container: 'nearest' })
  }, [open])
  return (
    <div ref={line} className="put-away">
      <div className={cx('row put-away-line', open && 'open')} role="treeitem" tabIndex={-1} aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="chevron" size={14} />
        <span className="title">{label}</span>
        <button
          className="icon-btn close"
          title="Hide (keep in Library)"
          onClick={(event) => {
            event.stopPropagation()
            dispatch({ type: 'hidePutAway' })
          }}
        >
          <Icon name="x" size={14} />
        </button>
      </div>
      {open && (
        <div className="children" role="group">
          {tabs.map((tab) => (
            <div
              key={tab.id}
              className="row"
              role="treeitem"
              tabIndex={-1}
              {...spokenTab(tab, undefined)}
              title={tabTooltip(tab, undefined)}
              onClick={(event) => event.detail <= 1 && dispatch({ type: 'bringBackPutAway', id: tab.id })}
            >
              <Favicon url={tab.url} favicon={tab.favicon} />
              <span className="title">{liveTabTitle(tab)}</span>
            </div>
          ))}
          <div className="row bring-back-all" role="treeitem" tabIndex={-1} onClick={() => dispatch({ type: 'bringBackAllPutAway' })}>
            <Icon name="reset" />
            <span className="title">Bring Back All</span>
          </div>
        </div>
      )}
    </div>
  )
}
