import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { applyAiChatDelta, type AiChatOp, type AiChatViewState } from '../../shared/ai-chat'
import type { ID } from '../../shared/types'
import { useSpaceTheme } from './api'
import { Icon } from './icons'
import { RECIPE_ICONS, accessAriaLabel } from './ai-chat-format'
import { ChatComposer, type ComposerDraft, type ComposerMenu } from './ai-chat-composer'
import { AccessMenu, HistoryMenu } from './ai-chat-menus'
import { MessageItem } from './ai-chat-messages'
import './base.css'
import './ai-chat.css'

type OpenMenu = 'history' | 'access' | ComposerMenu | null

const api = window.arc
const sendOp = (op: AiChatOp): Promise<boolean> => api.aiChat(op)

function AiChatApp() {
  const [state, setState] = useState<AiChatViewState | null>(null)
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [dismissedNotice, setDismissedNotice] = useState<string>()
  const listRef = useRef<HTMLDivElement>(null)
  const draftsRef = useRef(new Map<string, ComposerDraft>())
  const spaceIdRef = useRef<ID | undefined>(undefined)
  spaceIdRef.current = state?.spaceId

  const handleOp = useCallback((op: AiChatOp): Promise<boolean> => {
    if (op.kind === 'deleteThread') draftsRef.current.delete(op.threadId)
    const spaceId = spaceIdRef.current
    if (
      spaceId &&
      !('spaceId' in op && op.spaceId) &&
      op.kind !== 'sync' &&
      op.kind !== 'close' &&
      op.kind !== 'refreshModels' &&
      op.kind !== 'copyText' &&
      op.kind !== 'openUrl'
    ) {
      return sendOp({ ...op, spaceId })
    }
    return sendOp(op)
  }, [])

  const updateDraft = useCallback((threadId: string, next: ComposerDraft | undefined) => {
    const store = draftsRef.current
    if (!next || (!next.text && next.mentions.length === 0)) {
      store.delete(threadId)
      return
    }
    store.delete(threadId)
    store.set(threadId, next)
    if (store.size > 50) {
      const oldest = store.keys().next().value
      if (oldest) store.delete(oldest)
    }
  }, [])

  useEffect(() => {
    const off = api.onAiChat((update) => {
      if (update.kind === 'state') setState(update.state)
      else setState((prev) => applyAiChatDelta(prev, update))
    })
    sendOp({ kind: 'sync' })
    return off
  }, [])

  useSpaceTheme(state ? { color: state.accent, color2: state.accent2, appearance: state.appearance, scene: state.scene } : undefined)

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
    if (state?.busy && openMenu === 'history') setOpenMenu(null)
  }, [state?.busy, openMenu])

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

  if (!state) return <div className="chat-shell" />

  const anyProviderAvailable = state.providers.some((entry) => entry.available)
  const accessLabel = accessAriaLabel(state)
  const currentThread = state.threads.find((thread) => thread.id === state.threadId)
  const headerTitle = state.messages.length > 0 && currentThread?.title ? currentThread.title : 'New chat'
  const toggleMenu = (menu: Exclude<OpenMenu, null>) => setOpenMenu((current) => (current === menu ? null : menu))
  const composerMenu: ComposerMenu | null = openMenu === 'model' || openMenu === 'effort' || openMenu === 'attach' ? openMenu : null
  const showProviderNotice = !!state.providerNotice && state.providerNotice !== dismissedNotice

  return (
    <div className="chat-shell" data-testid="ai-chat-panel">
      <header className="chat-header">
        <div className="chat-head-title" title={headerTitle}>
          <span className="chat-head-name">{headerTitle}</span>
          {state.otherBusySpaces > 0 ? <span className="chat-busy-dot" title={`${state.otherBusySpaces} other Space working`} /> : null}
        </div>
        <div className="chat-head-actions">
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
              void handleOp({ kind: 'newThread' })
            }}
          >
            <Icon name="plus" size={15} />
          </button>
          <button
            type="button"
            data-chat-menu-keep
            data-testid="ai-chat-access-trigger"
            className={`chat-head-btn ${openMenu === 'access' ? 'active' : ''}`}
            aria-label={`Space access: ${accessLabel}`}
            aria-haspopup="menu"
            aria-expanded={openMenu === 'access'}
            title={`Space access in ${state.spaceName}: ${accessLabel}`}
            onClick={() => toggleMenu('access')}
          >
            <Icon name="more" size={16} stroke={2.4} />
          </button>
          <button type="button" className="chat-head-btn" title="Close panel" aria-label="Close AI chat panel" onClick={() => sendOp({ kind: 'close' })}>
            <Icon name="x" size={15} />
          </button>
        </div>
      </header>

      {openMenu === 'history' ? <HistoryMenu state={state} sendOp={handleOp} onClose={() => setOpenMenu(null)} /> : null}
      {openMenu === 'access' ? <AccessMenu state={state} sendOp={handleOp} /> : null}

      {showProviderNotice ? (
        <div className="chat-notice" data-testid="ai-chat-provider-notice">
          <span className="chat-notice-ico">
            <Icon name="info" size={15} />
          </span>
          <span className="chat-notice-text">{state.providerNotice}</span>
          <button type="button" className="chat-notice-close" aria-label="Dismiss notice" onClick={() => setDismissedNotice(state.providerNotice)}>
            <Icon name="x" size={12} />
          </button>
        </div>
      ) : null}

      {!anyProviderAvailable && state.messages.length > 0 ? (
        <div className="chat-notice">
          <span className="chat-notice-ico">
            <Icon name="info" size={15} />
          </span>
          <span className="chat-notice-text">No local agent detected. Install Claude Code or Codex to continue.</span>
          <button
            type="button"
            className="chat-btn"
            disabled={!!state.modelsRefreshing}
            onClick={() => void handleOp({ kind: 'refreshModels', force: true })}
          >
            {state.modelsRefreshing ? 'Checking…' : 'Check again'}
          </button>
        </div>
      ) : null}

      {state.activeTabNotice ? (
        <div className="chat-notice">
          <span className="chat-notice-ico">
            <Icon name="info" size={15} />
          </span>
          <span className="chat-notice-text">{state.activeTabNotice}</span>
        </div>
      ) : null}

      <div className="chat-messages" ref={listRef}>
        {state.messages.length === 0 ? (
          <div className={`chat-empty ${popoverOpen ? 'dimmed' : ''}`}>
            {anyProviderAvailable ? (
              state.spaceAccess ? (
                <>
                  <div className="chat-empty-head">
                    <div className="chat-empty-title">{state.activeTab ? 'Ask about this page' : 'How can I help?'}</div>
                  </div>
                  <div className="chat-starters">
                    {state.recipes.slice(0, 4).map((recipe) => (
                      <button
                        key={recipe.id}
                        type="button"
                        className="chat-starter"
                        onClick={() => {
                          if (recipe.id === 'summarize') void handleOp({ kind: 'summarize' })
                          else void handleOp({ kind: 'send', text: recipe.slash, mentions: [], spaceId: state.spaceId, threadId: state.threadId })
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
                  <div className="chat-empty-title">How can I help?</div>
                  <div className="chat-empty-sub">
                    {`${state.spaceName} is set to Off. Chat directly below, or allow AI chat to access tabs in this Space.`}
                  </div>
                  <div className="chat-empty-actions">
                    <button
                      type="button"
                      className="chat-btn primary"
                      data-testid="ai-chat-allow-read"
                      onClick={() => void handleOp({ kind: 'grantSpace', access: 'read' })}
                    >
                      Allow Read
                    </button>
                    <button
                      type="button"
                      className="chat-btn"
                      data-testid="ai-chat-allow-act"
                      onClick={() => void handleOp({ kind: 'grantSpace', access: 'act' })}
                    >
                      Allow Act
                    </button>
                  </div>
                </div>
              )
            ) : (
              <div className="chat-empty-head">
                <div className="chat-empty-title">Connect a local agent</div>
                <div className="chat-empty-sub">Install Claude Code or Codex on your computer to chat in YARC with your own subscription.</div>
                <div className="chat-empty-actions">
                  <button
                    type="button"
                    className="chat-btn"
                    disabled={!!state.modelsRefreshing}
                    onClick={() => void handleOp({ kind: 'refreshModels', force: true })}
                  >
                    {state.modelsRefreshing ? 'Checking…' : 'Check again'}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          state.messages.map((message, index) => (
            <MessageItem
              key={message.id}
              message={message}
              providers={state.providers}
              canRetry={!!state.canRetry && index === state.messages.length - 1}
              latestTurn={state.messages.length > 2 && index === state.messages.length - 1 && message.role === 'assistant'}
              sendOp={handleOp}
            />
          ))
        )}
      </div>

      <ChatComposer
        key={state.threadId}
        state={state}
        initialDraft={draftsRef.current.get(state.threadId)}
        onDraftChange={(next) => updateDraft(state.threadId, next)}
        openMenu={composerMenu}
        toggleMenu={toggleMenu}
        closeMenu={() => setOpenMenu(null)}
        sendOp={handleOp}
        onPopoverOpenChange={setPopoverOpen}
      />
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<AiChatApp />)
