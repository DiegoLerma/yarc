import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createRoot } from 'react-dom/client'
import { promptText, SEVERAL_DOWNLOADS, siteName, type AskingExtension, type PermissionPrompt } from '../../shared/permissions'
import { arc, useAppearance } from './api'
import { Icon } from './icons'
import './styles.css'
import './prompt.css'

/** Room for the popover's shadow and arrow; matches MARGIN in prompt-view.ts. */
const MARGIN = 16
const ARM_DELAY_MS = 600
/** Of the list's height, so a line cut off at the bottom is whole on the next screen. */
const SHOWN_MORE = 0.8

function hasMoreBelow(list: HTMLElement | null): boolean {
  return !!list && list.scrollHeight - list.scrollTop - list.clientHeight > 1
}

function App() {
  const [prompt, setPrompt] = useState<PermissionPrompt | null>(null)
  useAppearance(prompt?.appearance)
  // Allow starts disabled, so a click meant for the page can't land on it.
  const [armed, setArmed] = useState(false)
  const [onScreen, setOnScreen] = useState<string>()
  const [unread, setUnread] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const wishes = useRef<HTMLUListElement>(null)

  useLayoutEffect(() => setUnread(hasMoreBelow(wishes.current)), [prompt?.id])

  useEffect(() => {
    setArmed(false)
    if (!prompt || unread || onScreen !== prompt.id) return
    const timer = setTimeout(() => setArmed(true), ARM_DELAY_MS)
    return () => clearTimeout(timer)
  }, [prompt?.id, unread, onScreen])

  useEffect(() => {
    const off = arc.onPrompt(setPrompt)
    void arc.prompt({ kind: 'sync' })
    return off
  }, [])

  useLayoutEffect(() => {
    if (!prompt || !box.current) return setOnScreen(undefined)
    void arc.prompt({ kind: 'size', id: prompt.id, height: box.current.offsetHeight + 2 * MARGIN }).then(() => setOnScreen(prompt.id))
    box.current.focus()
  }, [prompt?.id, prompt?.arrowX])

  useLayoutEffect(() => {
    if (!prompt) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      // Escape is Not Now, so a site that asks on every page load goes quiet after the third.
      void arc.prompt({ kind: 'answer', id: prompt.id, answer: 'deny' })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [prompt?.id])

  if (!prompt) return null
  const answer = (a: 'allow' | 'deny') => void arc.prompt({ kind: 'answer', id: prompt.id, answer: a })
  const showMore = () => wishes.current?.scrollBy({ top: wishes.current.clientHeight * SHOWN_MORE })
  const arrow = prompt.arrowX !== undefined

  return (
    <div
      key={prompt.id}
      ref={box}
      className="perm"
      role="alertdialog"
      aria-labelledby="question"
      tabIndex={-1}
      style={{ transformOrigin: arrow ? `${prompt.arrowX! - MARGIN}px 0` : '0 0' }}
    >
      {arrow ? (
        <svg className="perm-arrow" width="24" height="11" viewBox="0 0 24 11" style={{ left: prompt.arrowX! - MARGIN - 12 }} aria-hidden="true">
          <path className="fill" d="M0 11.5C5 11.5 8 10 10 7L11 5.5Q12 4 13 5.5L14 7C16 10 19 11.5 24 11.5Z" />
          <path className="edge" d="M0 10.75C5 10.75 8 9.5 10 6.5L11 5Q12 3.4 13 5L14 6.5C16 9.5 19 10.75 24 10.75" />
        </svg>
      ) : null}
      <div className="perm-body" id="question">
        {prompt.extension ? <ExtensionQuestion extension={prompt.extension} wishes={wishes} onScroll={() => setUnread((before) => before && hasMoreBelow(wishes.current))} /> : <SiteQuestion prompt={prompt} />}
      </div>
      <div className="perm-buttons">
        <button onClick={() => answer('deny')}>Not Now</button>
        <button className="primary" disabled={!armed && !unread} onClick={() => (unread ? showMore() : answer('allow'))}>
          {unread ? 'Show More' : 'Allow'}
        </button>
      </div>
    </div>
  )
}

function SiteQuestion({ prompt }: { prompt: PermissionPrompt }) {
  const { icon, wants } = promptText(prompt.permission, prompt.mediaTypes, prompt.file)
  const site = siteName(prompt.origin)
  return (
    <>
      <span className="perm-icon">
        <Icon name={icon} size={19} stroke={1.8} />
      </span>
      <p className="perm-text">{prompt.permission === SEVERAL_DOWNLOADS ? `${site} wants to ${wants}` : `Allow ${site} to ${wants}?${prompt.pageMustTryAgain ? ' Then try again on the page.' : ''}`}</p>
    </>
  )
}

function ExtensionQuestion({ extension: { name, icon, wants }, wishes, onScroll }: { extension: AskingExtension; wishes: RefObject<HTMLUListElement | null>; onScroll: () => void }) {
  return (
    <>
      <span className="perm-icon">{icon ? <img src={icon} alt="" /> : <Icon name="puzzle" size={19} stroke={1.8} />}</span>
      <div className="perm-text">
        <bdi className="perm-name">{name}</bdi>
        This extension wants to:
        <ul className="perm-wants" ref={wishes} onScroll={onScroll}>
          {wants.map((want) => (
            <li key={want}>{want}</li>
          ))}
        </ul>
      </div>
    </>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
