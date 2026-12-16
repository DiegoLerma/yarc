import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { AiChatOp, AiChatViewState } from '../../shared/ai-chat'
import { Icon } from './icons'
import { RECIPE_ICONS, accessAriaLabel } from './ai-chat-format'
import { ChatComposer, type ComposerMenu } from './ai-chat-composer'
import { AccessMenu, HistoryMenu } from './ai-chat-menus'
import { MessageItem } from './ai-chat-messages'
import './base.css'
import './ai-chat.css'

type OpenMenu = 'history' | 'access' | ComposerMenu | null

const api = window.arc
const sendOp = (op: AiChatOp): void => void api.aiChat(op)

function AiChatApp() {
  const [state, setState] = useState<AiChatViewState | null>(null)
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [zoomShot, setZoomShot] = useState<string | null>(null)
  const [allowReadyId, setAllowReadyId] = useState<string>()
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const off = api.onAiChat((next) => setState(next))
    sendOp({ kind: 'sync' })
    return off
  }, [])

  useEffect(() => {
    if (!state) return
    document.documentElement.dataset.appearance = state.appearance
    document.documentElement.style.setProperty('--space', state.accent)
    document.documentElement.style.setProperty('--space-2', state.accent2 ?? state.accent)
  }, [state?.appearance, state?.accent, state?.accent2])

  const lastUserMessageId = useMemo(() => {
    const messages = state?.messages
    if (!messages?.length) return ''
    for (let index = messages.length - 1; index >= 0; index--) {
      if (messages[index].role === 'user') return messages[index].id
    }
    return ''
  }, [state?.messages])

  useEffect(() => {
    const listEl = listRef.current
    if (!listEl) return
    if (!lastUserMessageId) {
      listEl.scrollTop = 0
      return
    }
    const userNodes = listEl.querySelectorAll<HTMLElement>('.chat-msg.user')
    const latestUser = userNodes[userNodes.length - 1]
    if (!latestUser) return
    const delta = latestUser.getBoundingClientRect().top - listEl.getBoundingClientRect().top
    listEl.scrollTop = Math.max(0, listEl.scrollTop + delta - 8)
  }, [state?.threadId, lastUserMessageId])

  useEffect(() => {
    if (!openMenu) return
    const onPointerDown = (event: MouseEvent) => {
      if ((event.target as HTMLElement | null)?.closest('[data-chat-menu-keep]')) return
      setOpenMenu(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenMenu(null)
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [openMenu])

  useEffect(() => {
    const id = state?.permission?.id
    if (!id) return
    setAllowReadyId(undefined)
    const timer = window.setTimeout(() => setAllowReadyId(id), 500)
    return () => window.clearTimeout(timer)
  }, [state?.permission?.id])

  useEffect(() => {
    const id = state?.permission?.id
    if (!id || zoomShot || openMenu || popoverOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) sendOp({ kind: 'answerPermission', id, allow: false })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [state?.permission?.id, zoomShot, openMenu, popoverOpen])

  useEffect(() => {
    if (!zoomShot) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setZoomShot(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [zoomShot])

  if (!state) return <div className="chat-shell" />

  const currentProvider = state.providers.find((entry) => entry.id === state.provider)
  const anyProviderAvailable = state.providers.some((entry) => entry.available)
  const accessLabel = accessAriaLabel(state)
  const currentThread = state.threads.find((thread) => thread.id === state.threadId)
  const headerTitle = state.messages.length > 0 && currentThread?.title ? currentThread.title : 'New chat'
  const toggleMenu = (menu: Exclude<OpenMenu, null>) => setOpenMenu((current) => (current === menu ? null : menu))
  const composerMenu: ComposerMenu | null = openMenu === 'model' || openMenu === 'effort' || openMenu === 'attach' ? openMenu : null

  return (
    <div className={`chat-shell ${state.isSea ? 'sea-space' : ''}`} data-testid="ai-chat-panel">
      <header className="chat-header">
        <div className="chat-head-title" title={headerTitle}>
          <span className="chat-head-name">{headerTitle}</span>
          {state.otherBusySpaces > 0 ? <span className="chat-busy-dot" title={`${state.otherBusySpaces} other Space working`} /> : null}
        </div>
        <div className="chat-head-actions">
          <button
            type="button"
            data-testid="ai-chat-follow-toggle"
            className={`chat-head-btn ${state.followAgent ? 'follow-on' : ''}`}
            aria-pressed={state.followAgent}
            aria-label="Follow assistant"
            title={state.followAgent ? 'Following assistant (click to stop)' : 'Follow what the assistant reads'}
            onClick={() => sendOp({ kind: 'setFollowAgent', follow: !state.followAgent })}
          >
            <Icon name="eye" size={15} />
          </button>
          <button
            type="button"
            data-chat-menu-keep
            className={`chat-head-btn ${openMenu === 'history' ? 'active' : ''}`}
            title="Space chat history"
            aria-label="Space chat history"
            aria-haspopup="menu"
            aria-expanded={openMenu === 'history'}
            disabled={state.busy}
            onClick={() => toggleMenu('history')}
          >
            <Icon name="clock" size={15} />
          </button>
          <button
            type="button"
            className="chat-head-btn"
            title="New chat"
            aria-label="New chat"
            disabled={state.busy}
            onClick={() => {
              setOpenMenu(null)
              sendOp({ kind: 'newThread' })
            }}
          >
            <Icon name="plus" size={15} />
          </button>
          <button
            type="button"
            data-chat-menu-keep
            data-testid="ai-chat-access-trigger"
            className={`chat-head-btn ${openMenu === 'access' ? 'active' : ''}`}
            aria-label={accessLabel}
            aria-haspopup="menu"
            aria-expanded={openMenu === 'access'}
            title={`Permissions in ${state.spaceName} (${accessLabel})`}
            onClick={() => toggleMenu('access')}
          >
            <Icon name="more" size={16} stroke={2.4} />
          </button>
          <button type="button" className="chat-head-btn" title="Close panel" aria-label="Close AI chat panel" onClick={() => sendOp({ kind: 'close' })}>
            <Icon name="x" size={15} />
          </button>
        </div>
      </header>

      {openMenu === 'history' ? <HistoryMenu state={state} sendOp={sendOp} onClose={() => setOpenMenu(null)} /> : null}
      {openMenu === 'access' ? <AccessMenu state={state} currentProvider={currentProvider} sendOp={sendOp} onClose={() => setOpenMenu(null)} /> : null}

      {state.activeTabNotice ? (
        <div className="chat-notice">
          <span className="chat-notice-ico">
            <Icon name="info" size={15} />
          </span>
          <span>{state.activeTabNotice}</span>
        </div>
      ) : null}

      <div className="chat-messages" ref={listRef}>
        {state.messages.length === 0 ? (
          <div className={`chat-empty ${popoverOpen ? 'dimmed' : ''}`}>
            {anyProviderAvailable ? (
              <>
                <div className="chat-empty-head">
                  <div className="chat-empty-title">{state.activeTab ? 'Ask about this page' : 'How can I help?'}</div>
                  {state.securityMode === 'full-access' ? (
                    <div className="chat-empty-sub">{`${state.provider === 'codex' ? 'Codex' : 'Claude'} · Files & terminal with approval`}</div>
                  ) : null}
                </div>
                <div className="chat-starters">
                  {state.recipes.slice(0, 4).map((recipe) => (
                    <button
                      key={recipe.id}
                      type="button"
                      className="chat-starter"
                      onClick={() => {
                        if (recipe.id === 'summarize') sendOp({ kind: 'summarize' })
                        else sendOp({ kind: 'send', text: recipe.slash, mentions: [] })
                      }}
                    >
                      <span className="chat-starter-ico">
                        <Icon name={RECIPE_ICONS[recipe.id] ?? 'note'} size={14} />
                      </span>
                      <span className="chat-starter-label">{recipe.title}</span>
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <div className="chat-empty-head">
                <div className="chat-empty-title">Connect a local agent</div>
                <div className="chat-empty-sub">Install Claude Code or Codex on your computer to chat in YARC with your own subscription.</div>
              </div>
            )}
          </div>
        ) : (
          state.messages.map((message, index) => (
            <MessageItem
              key={message.id}
              message={message}
              canRetry={!state.busy && index === state.messages.length - 1}
              latestTurn={state.messages.length > 2 && index === state.messages.length - 1 && message.role === 'assistant'}
              sendOp={sendOp}
              onZoomShot={setZoomShot}
            />
          ))
        )}
      </div>

      <ChatComposer
        key={state.spaceId}
        state={state}
        openMenu={composerMenu}
        toggleMenu={toggleMenu}
        closeMenu={() => setOpenMenu(null)}
        allowReadyId={allowReadyId}
        sendOp={sendOp}
        onPopoverOpenChange={setPopoverOpen}
      />

      {zoomShot ? (
        <div className="chat-lightbox" role="dialog" aria-modal="true" aria-label="Screenshot captured by assistant" onClick={() => setZoomShot(null)}>
          <img className="chat-lightbox-img" src={zoomShot} alt="Expanded screenshot" />
        </div>
      ) : null}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<AiChatApp />)
