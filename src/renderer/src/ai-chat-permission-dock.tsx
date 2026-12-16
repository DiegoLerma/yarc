import type { AiChatOp, AiChatPermissionRequest } from '../../shared/ai-chat'
import { Icon } from './icons'
import { friendlyToolLabel } from './ai-chat-format'

export function PermissionDock({
  permission,
  spaceName,
  pendingCount,
  allowReadyId,
  sendOp
}: {
  permission: AiChatPermissionRequest
  spaceName: string
  pendingCount?: number
  allowReadyId?: string
  sendOp: (op: AiChatOp) => void
}) {
  const kind = permission.kind ?? 'tool'
  const testId =
    kind === 'act-upgrade'
      ? 'ai-chat-act-upgrade'
      : kind === 'computer-upgrade'
        ? 'ai-chat-computer-upgrade'
        : kind === 'page-approval'
          ? 'ai-chat-page-approval'
          : 'ai-chat-tool-approval'
  const iconName = kind === 'act-upgrade' ? 'sparkle' : kind === 'page-approval' && !permission.sensitive ? 'globe' : 'shield'
  const sensitive = !!permission.sensitive || kind === 'tool' || kind === 'computer-upgrade'
  const actorName = permission.provider === 'codex' ? 'Codex' : 'Claude'
  const allowLocked = allowReadyId !== permission.id

  return (
    <div className={`chat-dock-card${sensitive ? ' sensitive' : ''}`} data-testid={testId}>
      <div className="chat-dock-head">
        <span className="chat-dock-ico" aria-hidden="true">
          <Icon name={iconName} size={14} />
        </span>
        <div className="chat-dock-title">
          {kind === 'act-upgrade' ? (
            <>
              <span>Allow acting in</span>
              <span className="chat-space-dot" aria-hidden="true" />
              <span>{`${permission.spaceName ?? spaceName}?`}</span>
            </>
          ) : kind === 'computer-upgrade' ? (
            <span>Allow files &amp; terminal in this chat?</span>
          ) : kind === 'page-approval' ? (
            <span>{permission.summary}</span>
          ) : (
            <span>Allow local tool access?</span>
          )}
        </div>
        {(pendingCount ?? 0) > 1 ? <span className="chat-rec-pill">{`1 of ${pendingCount}`}</span> : null}
      </div>

      {kind === 'act-upgrade' ? (
        permission.reason ? (
          <>
            <div className="chat-dock-sub">Lets the assistant click, type, navigate, and organize tabs in this Space.</div>
            <div className="chat-dock-quote">{`${actorName} says: “${permission.reason}”`}</div>
          </>
        ) : (
          <div className="chat-dock-sub">
            {`${friendlyToolLabel(permission.toolName).title}${permission.summary && permission.summary !== permission.toolName ? ` · ${permission.summary}` : ''}`}
          </div>
        )
      ) : kind === 'computer-upgrade' ? (
        <>
          <div className="chat-dock-sub">
            {permission.provider === 'codex'
              ? 'Lets Codex request permission to run terminal commands and access local files.'
              : 'Lets Claude run commands, read local files, and use external tools. Rules already allowed in your Claude Code settings run without asking again.'}
          </div>
          {permission.reason ? <div className="chat-dock-quote">{`${actorName} says: “${permission.reason}”`}</div> : null}
        </>
      ) : kind === 'page-approval' && permission.pageSite ? (
        <div className="chat-dock-sub">
          {`Allows background requests to any site from ${permission.pageSite} in this tab (not navigations or password/card fields).`}
        </div>
      ) : kind === 'tool' ? (
        <div className="chat-dock-sub">{`${permission.toolName}: ${permission.summary}`}</div>
      ) : null}

      <div className="chat-dock-actions">
        {kind === 'act-upgrade' ? (
          <>
            <button
              type="button"
              className="chat-btn primary"
              disabled={allowLocked}
              onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: true, scope: 'space' })}
            >
              {`Allow in ${permission.spaceName ?? spaceName}`}
            </button>
            {permission.allowOnce !== false ? (
              <button
                type="button"
                className="chat-btn"
                disabled={allowLocked}
                onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: true, scope: 'once' })}
              >
                Allow once
              </button>
            ) : null}
            <button type="button" className="chat-btn ghost" onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: false })}>
              Not now
            </button>
          </>
        ) : kind === 'computer-upgrade' ? (
          <>
            <button
              type="button"
              className="chat-btn primary"
              disabled={allowLocked}
              onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: true })}
            >
              Include files &amp; terminal
            </button>
            <button type="button" className="chat-btn ghost" onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: false })}>
              Not now
            </button>
          </>
        ) : kind === 'page-approval' ? (
          <>
            {permission.pageSite ? (
              <button
                type="button"
                className="chat-btn primary"
                disabled={allowLocked}
                onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: true, scope: 'page' })}
              >
                Allow on this page
              </button>
            ) : permission.site ? (
              <button
                type="button"
                className="chat-btn primary"
                disabled={allowLocked}
                onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: true, scope: 'site' })}
              >
                {`Allow on ${permission.site}`}
              </button>
            ) : null}
            <button
              type="button"
              className="chat-btn"
              disabled={allowLocked}
              onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: true, scope: 'once' })}
            >
              Allow once
            </button>
            <button type="button" className="chat-btn ghost" onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: false })}>
              Not now
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="chat-btn primary"
              disabled={allowLocked}
              onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: true })}
            >
              Allow
            </button>
            <button type="button" className="chat-btn ghost" onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: false })}>
              Not now
            </button>
          </>
        )}
      </div>

      {kind === 'page-approval' ? (
        <div className="chat-dock-foot">
          <span>Esc to deny</span>
          <button
            type="button"
            className="chat-dock-link"
            disabled={allowLocked}
            onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: true, scope: 'everything' })}
          >
            Allow all for 30 min
          </button>
        </div>
      ) : (
        <div className="chat-dock-foot">
          <span>Esc to deny</span>
        </div>
      )}
    </div>
  )
}
