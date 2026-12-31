import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AI_CHAT_EFFORT_LABELS, AI_CHAT_MAX_QUEUED, findMentionTokensInText, type AiChatOp, type AiChatViewState } from '../../shared/ai-chat'
import type { ID } from '../../shared/types'
import { Icon } from './icons'
import {
  RECIPE_ICONS,
  compactModelTriggerLabel,
  makeMentionToken,
  type DraftMention
} from './ai-chat-format'
import { AttachMenu, EffortMenu, ModelMenu } from './ai-chat-menus'
import { ProviderIcon } from './ai-chat-messages'

export type ComposerMenu = 'model' | 'effort' | 'attach'

export interface ComposerDraft {
  text: string
  mentions: DraftMention[]
}

export function ChatComposer({
  state,
  initialDraft,
  onDraftChange,
  openMenu,
  toggleMenu,
  closeMenu,
  sendOp,
  onPopoverOpenChange
}: {
  state: AiChatViewState
  initialDraft?: ComposerDraft
  onDraftChange: (draft: ComposerDraft | undefined) => void
  openMenu: ComposerMenu | null
  toggleMenu: (menu: ComposerMenu) => void
  closeMenu: () => void
  sendOp: (op: AiChatOp) => Promise<boolean>
  onPopoverOpenChange: (open: boolean) => void
}) {
  const [draft, setDraft] = useState(() => initialDraft?.text ?? '')
  const [caret, setCaret] = useState(() => initialDraft?.text.length ?? 0)
  const [mentions, setMentions] = useState<DraftMention[]>(() => initialDraft?.mentions ?? [])
  const [popIndex, setPopIndex] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const pendingCaretRef = useRef<number | null>(null)
  const draftRef = useRef(draft)
  draftRef.current = draft
  const onDraftChangeRef = useRef(onDraftChange)
  onDraftChangeRef.current = onDraftChange

  useEffect(() => {
    onDraftChangeRef.current(draft || mentions.length ? { text: draft, mentions } : undefined)
  }, [draft, mentions])

  useLayoutEffect(() => {
    const inputEl = inputRef.current
    if (!inputEl) return
    if (pendingCaretRef.current !== null) {
      const targetPos = Math.min(pendingCaretRef.current, inputEl.value.length)
      pendingCaretRef.current = null
      inputEl.focus()
      inputEl.setSelectionRange(targetPos, targetPos)
      setCaret(targetPos)
    }
    inputEl.style.height = 'auto'
    const maxHeight = Math.min(280, Math.max(120, Math.round(window.innerHeight * 0.4)))
    const nextHeight = Math.min(inputEl.scrollHeight, maxHeight)
    inputEl.style.height = `${Math.max(nextHeight, 24)}px`
    inputEl.style.overflowY = inputEl.scrollHeight > maxHeight ? 'auto' : 'hidden'
  }, [draft, state.threadId, state.spaceId])

  useEffect(() => {
    const onWindowFocus = () => {
      if (!window.getSelection()?.toString()) inputRef.current?.focus()
    }
    window.addEventListener('focus', onWindowFocus)
    return () => window.removeEventListener('focus', onWindowFocus)
  }, [])

  const slashQuery = useMemo(() => {
    const before = draft.slice(0, Math.min(caret, draft.length))
    const match = /^\/([^\s]*)$/.exec(before)
    return match ? match[1].toLowerCase() : undefined
  }, [draft, caret])

  const atMatch = useMemo(() => {
    const before = draft.slice(0, Math.min(caret, draft.length))
    const match = /(?:^|[^\p{L}\p{N}_])@([^\s@]*)$/u.exec(before)
    if (!match) return undefined
    const atIndex = match.index + (match[0].startsWith('@') ? 0 : 1)
    return { query: match[1].toLowerCase(), start: atIndex, end: before.length }
  }, [draft, caret])

  const recipeMatches = useMemo(() => {
    if (slashQuery === undefined) return []
    return state.recipes.filter((recipe) => recipe.slash.slice(1).toLowerCase().includes(slashQuery) || recipe.title.toLowerCase().includes(slashQuery))
  }, [slashQuery, state.recipes])

  const tabMatches = useMemo(() => {
    if (atMatch === undefined || !state.spaceAccess) return []
    return state.tabs.filter((tab) => `${tab.title} ${tab.url}`.toLowerCase().includes(atMatch.query)).slice(0, 8)
  }, [atMatch, state.spaceAccess, state.tabs])

  const popKind = recipeMatches.length ? 'slash' : tabMatches.length ? 'at' : undefined

  useEffect(() => {
    setPopIndex(0)
    onPopoverOpenChange(!!popKind)
  }, [popKind, slashQuery, atMatch?.query, onPopoverOpenChange])

  const currentProvider = state.providers.find((entry) => entry.id === state.provider)
  const anyProviderAvailable = state.providers.some((entry) => entry.available)
  const currentProviderAvailable = !!currentProvider?.available
  const models = currentProvider?.models ?? []
  const activeModel = models.find((option) => option.id === state.model)
  const efforts = activeModel?.efforts?.length ? activeModel.efforts : currentProvider?.efforts ?? ['low', 'medium', 'high']
  const modelTriggerLabel = compactModelTriggerLabel(state.provider, activeModel?.label, state.model)
  const queueFull = state.busy && state.queuedCount >= AI_CHAT_MAX_QUEUED
  const hasComposerChips = state.queuedCount > 0 || !!state.draftSelection

  const submit = async () => {
    const submittedDraft = draft
    const text = submittedDraft.trim()
    if (!text || !currentProviderAvailable || queueFull || submitting) return
    closeMenu()
    const presentTokens = findMentionTokensInText(
      text,
      mentions.map((entry) => entry.token)
    )
    const activeMentions = mentions.filter((entry) => presentTokens.has(entry.token))
    const mentionLabels: Record<string, string> = {}
    for (const entry of activeMentions) mentionLabels[entry.id] = entry.token
    setSubmitting(true)
    try {
      const accepted = await sendOp({
        kind: 'send',
        text,
        mentions: activeMentions.map((entry) => entry.id),
        mentionLabels,
        spaceId: state.spaceId,
        threadId: state.threadId,
        expectedAccess: state.spaceAccess ?? ''
      })
      if (accepted && draftRef.current === submittedDraft) {
        onDraftChangeRef.current(undefined)
        setDraft('')
        setCaret(0)
        setMentions([])
      }
    } finally {
      setSubmitting(false)
    }
  }

  const pickRecipe = (slash: string) => {
    const tokenEnd = draft.search(/\s/)
    const rest = tokenEnd < 0 ? '' : draft.slice(tokenEnd).trimStart()
    const next = rest ? `${slash} ${rest}` : `${slash} `
    pendingCaretRef.current = next.length
    setDraft(next)
  }

  const pickTab = (id: ID) => {
    const tab = state.tabs.find((candidate) => candidate.id === id)
    if (!tab) return
    const token = makeMentionToken(tab.title || tab.url, mentions, id)
    setMentions((prev) => (prev.some((entry) => entry.id === id) ? prev : [...prev, { id, token }]))
    const start = atMatch?.start ?? draft.length
    const end = atMatch?.end ?? draft.length
    const inserted = `@${token} `
    pendingCaretRef.current = start + inserted.length
    setDraft(`${draft.slice(0, start)}${inserted}${draft.slice(end)}`)
  }

  return (
    <div className="chat-composer-wrap">
      {popKind === 'slash' ? (
        <div className="chat-popover" role="listbox" aria-label="Recipes">
          {recipeMatches.map((recipe, index) => (
            <button
              key={recipe.id}
              type="button"
              className={`chat-pop-item ${index === popIndex ? 'active' : ''}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pickRecipe(recipe.slash)}
            >
              <span className="chat-pop-lead">
                <span className="chat-pop-ico">
                  <Icon name={RECIPE_ICONS[recipe.id] ?? 'note'} size={13} />
                </span>
                <span className="chat-pop-title">{recipe.title}</span>
              </span>
              <span className="chat-pop-sub mono">{recipe.slash}</span>
            </button>
          ))}
        </div>
      ) : null}

      {popKind === 'at' ? (
        <div className="chat-popover" role="listbox" aria-label="Space tabs">
          {tabMatches.map((tab, index) => (
            <button
              key={tab.id}
              type="button"
              className={`chat-pop-item ${index === popIndex ? 'active' : ''}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pickTab(tab.id)}
            >
              <span className="chat-pop-lead">
                <span className="chat-pop-ico">
                  <Icon name="globe" size={12} />
                </span>
                <span className="chat-pop-title">{tab.title}</span>
              </span>
              <span className="chat-pop-sub">{tab.section}</span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="chat-input-box">
        {openMenu === 'model' ? <ModelMenu state={state} sendOp={sendOp} onClose={closeMenu} /> : null}
        {openMenu === 'effort' ? <EffortMenu spaceId={state.spaceId} efforts={efforts} currentEffort={state.effort} sendOp={sendOp} onClose={closeMenu} /> : null}

        {hasComposerChips ? (
          <div className="chat-draft-chips">
            {state.queuedCount > 0 ? (
              <span className="chat-draft-chip">
                <Icon name="clock" size={11} />
                <span className="chat-draft-chip-label">{`Queued (${state.queuedCount}): ${state.queuedPreview ?? ''}`}</span>
                <button type="button" className="chat-draft-chip-close" aria-label="Clear queue" onClick={() => sendOp({ kind: 'clearQueue', spaceId: state.spaceId })}>
                  <Icon name="x" size={11} />
                </button>
              </span>
            ) : null}
            {state.draftSelection ? (
              <span className="chat-draft-chip" title={state.draftSelection.preview}>
                <Icon name="note" size={11} />
                <span className="chat-draft-chip-label">{`“${state.draftSelection.preview.slice(0, 28)}…”`}</span>
                <button type="button" className="chat-draft-chip-close" aria-label="Remove selection" onClick={() => sendOp({ kind: 'clearSelection', spaceId: state.spaceId })}>
                  <Icon name="x" size={11} />
                </button>
              </span>
            ) : null}
          </div>
        ) : null}

        {openMenu === 'attach' ? (
          <AttachMenu
            canMentionTabs={!!state.spaceAccess}
            onInsertMention={() => {
              closeMenu()
              const pos = inputRef.current?.selectionStart ?? draft.length
              const before = draft.slice(0, pos)
              const insert = before.length > 0 && !/\s$/.test(before) ? ' @' : '@'
              pendingCaretRef.current = pos + insert.length
              setDraft(`${before}${insert}${draft.slice(pos)}`)
            }}
            onInsertRecipe={() => {
              closeMenu()
              const trimmed = draft.trimStart()
              const tokenEnd = trimmed.search(/\s/)
              const next = trimmed.startsWith('/') ? trimmed : trimmed ? `/ ${trimmed}` : '/'
              const nextCaret = trimmed.startsWith('/') ? (tokenEnd < 0 ? trimmed.length : tokenEnd) : 1
              if (next === draft) {
                inputRef.current?.focus()
                inputRef.current?.setSelectionRange(nextCaret, nextCaret)
                setCaret(nextCaret)
              } else {
                pendingCaretRef.current = nextCaret
                setDraft(next)
              }
            }}
          />
        ) : null}

        <textarea
          ref={inputRef}
          autoFocus
          rows={1}
          className="chat-textarea"
          placeholder={
            anyProviderAvailable
              ? state.messages.length > 0 || state.busy
                ? 'Reply…'
                : state.spaceAccess
                  ? 'Ask about this page…'
                  : 'Ask anything…'
              : 'Install Claude Code or Codex to start'
          }
          disabled={!anyProviderAvailable}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value)
            setCaret(event.target.selectionStart ?? event.target.value.length)
          }}
          onClick={(event) => setCaret(event.currentTarget.selectionStart ?? draft.length)}
          onKeyUp={(event) => setCaret(event.currentTarget.selectionStart ?? draft.length)}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? draft.length)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (popKind) {
              const count = popKind === 'slash' ? recipeMatches.length : tabMatches.length
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setPopIndex((prev) => (prev + 1) % count)
                return
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault()
                setPopIndex((prev) => (prev - 1 + count) % count)
                return
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                event.preventDefault()
                if (popKind === 'slash' && recipeMatches[popIndex]) pickRecipe(recipeMatches[popIndex].slash)
                if (popKind === 'at' && tabMatches[popIndex]) pickTab(tabMatches[popIndex].id)
                return
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                if (popKind === 'at' && atMatch) {
                  pendingCaretRef.current = atMatch.start
                  setDraft(`${draft.slice(0, atMatch.start)}${draft.slice(atMatch.end)}`)
                } else {
                  pendingCaretRef.current = 0
                  setDraft((prev) => prev.replace(/^\/[^\s]*\s?/, ''))
                }
                return
              }
            }
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              void submit()
            }
          }}
        />

        <div className="chat-composer-foot">
          <div className="chat-composer-left">
            <button
              type="button"
              data-chat-menu-keep
              className={`chat-icon-btn ${openMenu === 'attach' ? 'open' : ''}`}
              title="Mention tab (@) or recipe (/)"
              aria-label="Mention tab or recipe"
              aria-haspopup="menu"
              aria-expanded={openMenu === 'attach'}
              disabled={!anyProviderAvailable}
              onClick={() => toggleMenu('attach')}
            >
              <Icon name="plus" size={15} />
            </button>
          </div>

          <div className="chat-composer-right">
            <button
              type="button"
              data-chat-menu-keep
              data-testid="ai-chat-model-trigger"
              className={`chat-inline-trigger model ${openMenu === 'model' ? 'open' : ''} ${state.modelUnavailable ? 'warn' : ''}`}
              aria-label="Agent and model"
              aria-haspopup="menu"
              aria-expanded={openMenu === 'model'}
              title={
                state.modelUnavailable
                  ? `${currentProvider?.label ?? 'Agent'} · ${modelTriggerLabel} (not in current catalog)`
                  : `${currentProvider?.label ?? 'Agent'} · ${activeModel?.label ?? modelTriggerLabel}`
              }
              disabled={state.busy || !anyProviderAvailable}
              onClick={() => {
                if (openMenu !== 'model') void sendOp({ kind: 'refreshModels' })
                toggleMenu('model')
              }}
            >
              <span className="chat-trigger-ico" aria-hidden="true">
                <ProviderIcon provider={state.provider} size={12} />
              </span>
              <span className="chat-trigger-label">{modelTriggerLabel}</span>
            </button>

            <button
              type="button"
              data-chat-menu-keep
              data-testid="ai-chat-effort-trigger"
              className={`chat-inline-trigger effort ${openMenu === 'effort' ? 'open' : ''}`}
              aria-label="Reasoning effort"
              aria-haspopup="menu"
              aria-expanded={openMenu === 'effort'}
              title={`Reasoning: ${AI_CHAT_EFFORT_LABELS[state.effort]}`}
              disabled={state.busy || !anyProviderAvailable}
              onClick={() => toggleMenu('effort')}
            >
              <span className="chat-trigger-label">{AI_CHAT_EFFORT_LABELS[state.effort]}</span>
            </button>

            {state.busy ? (
              <div className="chat-busy-actions">
                {draft.trim() ? (
                  <button
                    type="button"
                    className="chat-send-btn"
                    aria-label="Queue"
                    title={queueFull ? `Queue is full (${AI_CHAT_MAX_QUEUED} messages max)` : 'Queue next message (Enter)'}
                    disabled={!currentProviderAvailable || queueFull || submitting}
                    onClick={() => void submit()}
                  >
                    <Icon name="arrowUp" size={14} stroke={2.2} />
                  </button>
                ) : null}
                <button type="button" className="chat-stop-btn" aria-label="Stop" title="Stop" onClick={() => void sendOp({ kind: 'cancel', spaceId: state.spaceId, threadId: state.threadId })}>
                  <span className="chat-stop-square" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <button type="button" className="chat-send-btn" aria-label="Send" title="Send (Enter)" disabled={!draft.trim() || !currentProviderAvailable || submitting} onClick={() => void submit()}>
                <Icon name="arrowUp" size={14} stroke={2.2} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
