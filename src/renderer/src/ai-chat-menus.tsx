import {
  AI_CHAT_EFFORT_HINTS,
  AI_CHAT_EFFORT_LABELS,
  type AiChatEffort,
  type AiChatOp,
  type AiChatProviderInfo,
  type AiChatViewState
} from '../../shared/ai-chat'
import { Icon } from './icons'
import { ACCESS_OPTIONS } from './ai-chat-format'
import { ProviderIcon } from './ai-chat-messages'

export function HistoryMenu({ state, sendOp, onClose }: { state: AiChatViewState; sendOp: (op: AiChatOp) => void; onClose: () => void }) {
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
              sendOp({ kind: 'selectThread', threadId: thread.id })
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
            onClick={() => sendOp({ kind: 'deleteThread', threadId: thread.id })}
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      ))}
    </div>
  )
}

export function AccessMenu({
  state,
  currentProvider,
  sendOp,
  onClose
}: {
  state: AiChatViewState
  currentProvider: AiChatProviderInfo | undefined
  sendOp: (op: AiChatOp) => void
  onClose: () => void
}) {
  return (
    <div className="chat-menu from-context" data-chat-menu-keep data-testid="ai-chat-access-menu" role="menu" aria-label="Permissions and isolation">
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
            onClick={() => sendOp({ kind: 'grantSpace', access: option.value })}
          >
            {option.label}
          </button>
        ))}
      </div>

      <div className="chat-menu-divider" />
      <div className="chat-menu-section-label">Computer access</div>

      <button
        type="button"
        role="menuitemradio"
        aria-checked={state.securityMode === 'browser-only'}
        disabled={state.busy}
        className={`chat-menu-item ${state.securityMode === 'browser-only' ? 'active' : ''}`}
        onClick={() => {
          sendOp({ kind: 'setSecurityMode', mode: 'browser-only' })
          onClose()
        }}
      >
        <span className="chat-menu-item-text">
          <span className="chat-menu-item-title">Browser only</span>
          <span className="chat-menu-item-sub">
            {currentProvider?.isolation === 'partial'
              ? 'No shell or external MCPs; Codex keeps a partial read-only sandbox.'
              : 'YARC tabs only; no local files or terminal access.'}
          </span>
        </span>
        {state.securityMode === 'browser-only' ? (
          <span className="chat-menu-check">
            <Icon name="check" size={14} stroke={2.2} />
          </span>
        ) : null}
      </button>

      <button
        type="button"
        role="menuitemradio"
        aria-checked={state.securityMode === 'full-access'}
        disabled={state.busy}
        className={`chat-menu-item ${state.securityMode === 'full-access' ? 'active' : ''}`}
        onClick={() => {
          sendOp({ kind: 'setSecurityMode', mode: 'full-access' })
          onClose()
        }}
      >
        <span className="chat-menu-item-text">
          <span className="chat-menu-item-title">Include files & terminal</span>
          <span className="chat-menu-item-sub">Can ask permission to use local files and terminal commands.</span>
        </span>
        {state.securityMode === 'full-access' ? (
          <span className="chat-menu-check">
            <Icon name="check" size={14} stroke={2.2} />
          </span>
        ) : null}
      </button>

      <div className="chat-menu-divider" />

      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={state.followAgent}
        className={`chat-menu-item ${state.followAgent ? 'active' : ''}`}
        onClick={() => sendOp({ kind: 'setFollowAgent', follow: !state.followAgent })}
      >
        <span className="chat-menu-item-text">
          <span className="chat-menu-item-title">Follow assistant</span>
          <span className="chat-menu-item-sub">Automatically switch tabs to see what the assistant reads.</span>
        </span>
        {state.followAgent ? (
          <span className="chat-menu-check">
            <Icon name="check" size={14} stroke={2.2} />
          </span>
        ) : null}
      </button>
    </div>
  )
}

export function ModelMenu({ state, sendOp, onClose }: { state: AiChatViewState; sendOp: (op: AiChatOp) => void; onClose: () => void }) {
  return (
    <div className="chat-menu above-composer model" data-chat-menu-keep data-testid="ai-chat-model-menu" role="menu" aria-label="Agent and model">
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
                  sendOp({ kind: 'setModel', provider: provider.id, model: option.id })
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
  efforts,
  currentEffort,
  sendOp,
  onClose
}: {
  efforts: AiChatEffort[]
  currentEffort: AiChatEffort
  sendOp: (op: AiChatOp) => void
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
            sendOp({ kind: 'setEffort', effort: level })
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

export function AttachMenu({ onInsertMention, onInsertRecipe }: { onInsertMention: () => void; onInsertRecipe: () => void }) {
  return (
    <div className="chat-menu above-composer attach" data-chat-menu-keep role="menu" aria-label="Add context">
      <button type="button" role="menuitem" className="chat-menu-item" onClick={onInsertMention}>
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
