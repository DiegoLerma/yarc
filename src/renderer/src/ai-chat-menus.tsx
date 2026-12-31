import {
  AI_CHAT_EFFORT_HINTS,
  AI_CHAT_EFFORT_LABELS,
  type AiChatEffort,
  type AiChatOp,
  type AiChatViewState
} from '../../shared/ai-chat'
import { Icon } from './icons'
import { ACCESS_OPTIONS, compactModelTriggerLabel } from './ai-chat-format'
import { ProviderIcon } from './ai-chat-messages'

export function HistoryMenu({ state, sendOp, onClose }: { state: AiChatViewState; sendOp: (op: AiChatOp) => Promise<boolean>; onClose: () => void }) {
  return (
    <div className="chat-menu from-top" data-chat-menu-keep data-testid="ai-chat-history" role="menu" aria-label="Space chat history">
      <div className="chat-menu-head">
        <span className="chat-pop-lead">
          <span className="chat-space-dot" aria-hidden="true" />
          <span>{`Chats · ${state.spaceName}`}</span>
        </span>
        <span>{`${state.threads.length}`}</span>
      </div>
      {state.threads.map((thread) => (
        <div key={thread.id} className="chat-history-row">
          <button
            type="button"
            role="menuitem"
            className={`chat-history-item ${thread.id === state.threadId ? 'active' : ''}`}
            onClick={() => {
              onClose()
              sendOp({ kind: 'selectThread', threadId: thread.id, spaceId: state.spaceId })
            }}
          >
            <span className="chat-history-title">{thread.title}</span>
            <span className="chat-history-meta">{`${thread.messageCount}`}</span>
          </button>
          <button
            type="button"
            className="chat-history-del"
            title="Delete chat"
            aria-label={`Delete ${thread.title}`}
            onClick={() => sendOp({ kind: 'deleteThread', threadId: thread.id, spaceId: state.spaceId })}
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      ))}
    </div>
  )
}

export function AccessMenu({ state, sendOp }: { state: AiChatViewState; sendOp: (op: AiChatOp) => Promise<boolean> }) {
  const activeOption = ACCESS_OPTIONS.find((option) => option.value === (state.spaceAccess ?? '')) ?? ACCESS_OPTIONS[0]
  return (
    <div className="chat-menu from-context" data-chat-menu-keep data-testid="ai-chat-access-menu" role="menu" aria-label="Space access">
      <div className="chat-menu-section-label">
        <span>Space access</span>
        <span className="chat-space-dot" aria-hidden="true" />
        <span>{state.spaceName}</span>
      </div>
      <div className="chat-access-seg" role="radiogroup" aria-label="Space access">
        {ACCESS_OPTIONS.map((option) => (
          <button
            key={option.label}
            type="button"
            role="radio"
            aria-checked={(state.spaceAccess ?? '') === option.value}
            className={(state.spaceAccess ?? '') === option.value ? `active tone-${option.tone}` : ''}
            onClick={() => sendOp({ kind: 'grantSpace', access: option.value, spaceId: state.spaceId })}
          >
            {option.label}
          </button>
        ))}
      </div>
      <div className="chat-menu-note">{activeOption.detail}</div>
      <div className="chat-menu-divider" />
      <div className="chat-menu-note">AI chat only · separate from external AI apps · no terminal or file edits.</div>
    </div>
  )
}

export function ModelMenu({ state, sendOp, onClose }: { state: AiChatViewState; sendOp: (op: AiChatOp) => Promise<boolean>; onClose: () => void }) {
  return (
    <div className="chat-menu above-composer model" data-chat-menu-keep data-testid="ai-chat-model-menu" role="menu" aria-label="Agent and model">
      <div className="chat-menu-head">
        <span>Model</span>
        <button
          type="button"
          className={`chat-menu-refresh ${state.modelsRefreshing ? 'spinning' : ''}`}
          title={state.modelsRefreshing ? 'Checking available models…' : 'Refresh available models'}
          aria-label="Refresh available models"
          disabled={!!state.modelsRefreshing}
          onClick={() => sendOp({ kind: 'refreshModels', force: true })}
        >
          <Icon name="reload" size={12} />
        </button>
      </div>
      {state.providers.map((provider, providerIndex) => (
        <div key={provider.id} className="chat-model-group" role="group" aria-label={provider.label}>
          {providerIndex > 0 ? <div className="chat-menu-divider" /> : null}
          <div className="chat-model-group-head">
            <span className="chat-model-group-lead">
              <ProviderIcon provider={provider.id} size={13} />
              <span>{provider.label}</span>
            </span>
            {!provider.available ? <span className="chat-model-group-badge off">Not installed</span> : null}
          </div>
          {state.provider === provider.id && state.modelUnavailable ? (
            <button type="button" role="menuitemradio" aria-checked="true" disabled className="chat-menu-item active">
              <span className="chat-menu-item-text">
                <span className="chat-menu-item-title">{compactModelTriggerLabel(provider.id, undefined, state.model)}</span>
                <span className="chat-menu-item-sub">Saved on this chat · no longer in current catalog</span>
              </span>
              <span className="chat-menu-check">
                <Icon name="check" size={14} stroke={2.2} />
              </span>
            </button>
          ) : null}
          {provider.models.map((option) => {
            const selected = state.provider === provider.id && state.model === option.id
            return (
              <button
                key={`${provider.id}:${option.id}`}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                disabled={!provider.available}
                title={provider.available ? option.hint : provider.detail}
                className={`chat-menu-item ${selected ? 'active' : ''}`}
                onClick={() => {
                  sendOp({ kind: 'setModel', provider: provider.id, model: option.id, spaceId: state.spaceId })
                  onClose()
                }}
              >
                <span className="chat-menu-item-text">
                  <span className="chat-menu-item-title">{option.label}</span>
                  {option.hint ? <span className="chat-menu-item-sub">{option.hint}</span> : null}
                </span>
                {selected ? (
                  <span className="chat-menu-check">
                    <Icon name="check" size={14} stroke={2.2} />
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
      ))}
    </div>
  )
}

export function EffortMenu({
  spaceId,
  efforts,
  currentEffort,
  sendOp,
  onClose
}: {
  spaceId: string
  efforts: AiChatEffort[]
  currentEffort: AiChatEffort
  sendOp: (op: AiChatOp) => Promise<boolean>
  onClose: () => void
}) {
  return (
    <div className="chat-menu above-composer effort" data-chat-menu-keep data-testid="ai-chat-effort-menu" role="menu" aria-label="Reasoning effort">
      <div className="chat-menu-head">
        <span>Reasoning effort</span>
      </div>
      {efforts.map((level) => (
        <button
          key={level}
          type="button"
          role="menuitemradio"
          aria-checked={currentEffort === level}
          className={`chat-menu-item ${currentEffort === level ? 'active' : ''}`}
          onClick={() => {
            sendOp({ kind: 'setEffort', effort: level, spaceId })
            onClose()
          }}
        >
          <span className="chat-menu-item-text">
            <span className="chat-menu-item-title">{AI_CHAT_EFFORT_LABELS[level]}</span>
            <span className="chat-menu-item-sub">{AI_CHAT_EFFORT_HINTS[level]}</span>
          </span>
          {currentEffort === level ? (
            <span className="chat-menu-check">
              <Icon name="check" size={14} stroke={2.2} />
            </span>
          ) : null}
        </button>
      ))}
    </div>
  )
}

export function AttachMenu({
  canMentionTabs,
  onInsertMention,
  onInsertRecipe
}: {
  canMentionTabs: boolean
  onInsertMention: () => void
  onInsertRecipe: () => void
}) {
  return (
    <div className="chat-menu above-composer attach" data-chat-menu-keep role="menu" aria-label="Add context">
      <button
        type="button"
        role="menuitem"
        className="chat-menu-item"
        disabled={!canMentionTabs}
        title={canMentionTabs ? 'Mention a tab in this Space' : 'Allow Read or Act in this Space to mention tabs'}
        onClick={onInsertMention}
      >
        <span className="chat-pop-lead">
          <span className="chat-pop-ico">
            <Icon name="globe" size={13} />
          </span>
          <span className="chat-menu-item-title">Mention tab</span>
        </span>
        <span className="chat-pop-sub mono">@</span>
      </button>
      <button type="button" role="menuitem" className="chat-menu-item" onClick={onInsertRecipe}>
        <span className="chat-pop-lead">
          <span className="chat-pop-ico">
            <Icon name="note" size={13} />
          </span>
          <span className="chat-menu-item-title">Use recipe</span>
        </span>
        <span className="chat-pop-sub mono">/</span>
      </button>
    </div>
  )
}
