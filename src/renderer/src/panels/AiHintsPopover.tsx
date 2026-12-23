import { AI_SITE_LIST } from '../../../shared/ai-sites'
import type { AppState, ID, Rect } from '../../../shared/types'
import { hostOf } from '../../../shared/url'
import { dispatch } from '../api'
import { Icon } from '../icons'
import { Popover } from './Popover'

const WIDTH = 300

export function AiHintsPopover({ state, itemId, anchor, close }: { state: AppState; itemId: ID; anchor: Rect; close: () => void }) {
  const live = state.live[itemId]
  if (!live) return null
  const switchOffHere = () => {
    close()
    dispatch({ type: 'aiHintsSiteOff', id: itemId })
  }

  return (
    <Popover label="Listed as written by AI" anchor={anchor} width={WIDTH} sidebarRight={state.settings.sidebarRight} close={close}>
      <div className="popover-title">Listed as written by AI</div>
      <p className="popover-text">This page is on a list of AI content farms: sites whose articles are written by generative AI.</p>
      <div className="adblock-host">
        <span className="popover-label">Says who</span>
        <span>{AI_SITE_LIST.name}</span>
      </div>
      <div className="popover-line" />
      <button className="popover-row action" onClick={switchOffHere}>
        <Icon name="minus" size={14} />
        <span className="popover-label">No Hints on {hostOf(live.url)}</span>
      </button>
      <button className="popover-row action" onClick={() => dispatch({ type: 'aiHintsOff' })}>
        <Icon name="x" size={14} />
        <span className="popover-label">Turn Off Everywhere</span>
      </button>
    </Popover>
  )
}
