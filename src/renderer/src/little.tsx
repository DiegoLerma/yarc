import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { createRoot } from 'react-dom/client'
import type { LittleOp, LittleState } from '../../shared/ipc'
import { arc, dispatch, isMac } from './api'
import { FindBar } from './FindBar'
import { HostName, NotSecure } from './HostName'
import { Icon } from './icons'
import { ProblemCard, takeStep } from './PageProblems'
import './styles.css'
import './little.css'

function menuBelow(op: LittleOp) {
  return (e: MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    void arc.little(op, { x: Math.round(r.left), y: Math.round(r.bottom + 4) })
  }
}

function SiteName({ state }: { state?: LittleState }) {
  return (
    <>
      <button className="little-profile" onClick={menuBelow('profileMenu')} title="Open this page with another profile">
        <Icon name="profile" size={14} stroke={2} />
        <span className="little-profile-name">{state?.profileName}</span>
      </button>
      <div className="little-host">
        {state?.loading ? <span className="spinner" role="progressbar" aria-label="Loading" /> : null}
        <button onClick={() => void arc.little('editAddress')} title={state?.notSecure ? `Not secure: ${state.url}` : state?.url}>
          {state?.notSecure && <NotSecure />}
          {state && <HostName url={state.url} site={state.site} />}
        </button>
      </div>
      <button className="icon-btn" onClick={() => void arc.little('copyUrl')} title={`Copy URL (${isMac ? '⇧⌘C' : 'Ctrl+Shift+C'})`}>
        <Icon name="link" />
      </button>
    </>
  )
}

function AddressField({ url }: { url: string }) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.select(), [])
  return (
    <input
      ref={input}
      className="little-address"
      aria-label="Address"
      defaultValue={url}
      placeholder="Search or Enter URL…"
      spellCheck={false}
      onKeyDown={(event) => {
        const typed = event.currentTarget.value.trim()
        if (event.key === 'Enter' && typed) dispatch({ type: 'open', url: typed })
      }}
    />
  )
}

function App() {
  const [s, setS] = useState<LittleState>()
  useEffect(() => {
    const off = arc.onLittle(setS)
    void arc.little('sync')
    return off
  }, [])
  useEffect(() => {
    if (!s) return
    document.documentElement.style.setProperty('--little-bar', s.barColor)
    document.documentElement.style.setProperty('--space', s.spaceColor)
  }, [s?.barColor, s?.spaceColor])
  useEffect(() => {
    if (s?.title) document.title = s.title
  }, [s?.title])

  return (
    <div className={isMac ? 'mac' : 'win'}>
      <div className="little-bar">
        <div className="little-url">{s?.field === 'find' ? <FindBar /> : s?.field === 'address' ? <AddressField url={s.url} /> : <SiteName state={s} />}</div>
        <div className="little-open">
          <button className="little-open-main" onClick={() => void arc.little('openInMain')} title="Move this page into the main window">
            <span className="dim">Open in</span> {s?.spaceName ?? 'YARC'}
            <kbd>{isMac ? '⌘O' : 'Ctrl+O'}</kbd>
          </button>
          {s?.moreSpaces ? (
            <button className="little-open-more" onClick={menuBelow('spaceMenu')} title={`Open in another space (${isMac ? '⇧⌘O' : 'Ctrl+Shift+O'})`}>
              <Icon name="down" size={14} />
            </button>
          ) : null}
        </div>
      </div>
      {s?.problem ? (
        <div className="little-page">
          <ProblemCard problem={s.problem} canGoBack={s.canGoBack} loading={s.loading} onStep={takeStep('little', s.problem)} />
        </div>
      ) : null}
    </div>
  )
}

window.addEventListener('keydown', (event) => event.key === 'Escape' && dispatch({ type: 'stopFind' }))

createRoot(document.getElementById('root')!).render(<App />)
