import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { AI_NOTICE, AI_SITE_LIST } from '../../../shared/ai-sites'
import type { ID } from '../../../shared/types'
import { dispatch } from '../api'
import { Icon } from '../icons'
import './ai-notice.css'

const STAYS_MS = 10_000
/** So it doesn't vanish the moment the pointer leaves it. */
const STAYS_AFTER_POINTER_MS = 1000

export function AiNotice({ itemId, site, close }: { itemId: ID; site: string; close: () => void }) {
  const [explainedAt, setExplainedAt] = useState<number>()
  const [pointerOver, setPointerOver] = useState(false)
  const leftMs = useRef(STAYS_MS)
  useEffect(() => {
    if (pointerOver) return
    const started = Date.now()
    const closing = setTimeout(close, Math.max(leftMs.current, STAYS_AFTER_POINTER_MS))
    return () => {
      clearTimeout(closing)
      leftMs.current -= Date.now() - started
    }
  }, [pointerOver])
  const explain = (saysWho: HTMLElement | undefined) => {
    setExplainedAt(saysWho && Math.max(0, Math.min(saysWho.getBoundingClientRect().left, window.innerWidth - AI_NOTICE.explanationWidth)))
    dispatch({ type: 'aiHintsExplain', on: !!saysWho })
  }
  return (
    <div className="ai-notice" style={{ '--notice-height': `${AI_NOTICE.height}px`, '--explanation-width': `${AI_NOTICE.explanationWidth}px` } as CSSProperties}>
      <div className="ai-notice-bar" role="status" onMouseEnter={() => setPointerOver(true)} onMouseLeave={() => setPointerOver(false)}>
        <span className="ai-notice-badge">AI</span>
        <span className="ai-notice-text">{site} is on a list of sites written by AI</span>
        <button
          className="ai-notice-says-who"
          aria-describedby="ai-notice-explanation"
          onMouseEnter={(event) => explain(event.currentTarget)}
          onMouseLeave={() => explain(undefined)}
          onFocus={(event) => explain(event.currentTarget)}
          onBlur={() => explain(undefined)}
        >
          Says who?
        </button>
        <button className="ai-notice-quiet" onClick={() => dispatch({ type: 'aiHintsQuietSite', id: itemId })}>
          Don’t show for this site
        </button>
        <button className="icon-btn" title="Got it" onClick={close}>
          <Icon name="x" size={13} />
        </button>
      </div>
      {explainedAt === undefined ? null : (
        <p id="ai-notice-explanation" className="ai-notice-explanation" role="tooltip" style={{ left: explainedAt }}>
          {AI_SITE_LIST.name}, a public list of AI content farms: sites whose articles are written by generative AI. YARC goes by the sites its maintainers added by hand.
        </p>
      )}
    </div>
  )
}
