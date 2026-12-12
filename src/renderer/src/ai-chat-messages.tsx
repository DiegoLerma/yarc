import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AiChatBlock, AiChatMessage, AiChatOp, AiChatPermissionRequest, AiChatProvider } from '../../shared/ai-chat'
import type { ID } from '../../shared/types'
import { Icon } from './icons'
import {
  describeToolDetail,
  escapeRegExp,
  formatUsage,
  friendlyToolLabel,
  groupBlocks,
  resolvedBlocks,
  traceSummaryLabel
} from './ai-chat-format'

export function ProviderIcon({ provider, size = 14 }: { provider: AiChatProvider; size?: number }) {
  if (provider === 'codex') {
    return (
      <svg width={size} height={size} viewBox="100 100 411 411" fill="currentColor" aria-hidden="true">
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M252.794 108.802C289.191 99.0484 326.265 110.305 351.148 135.135C385.113 126.072 422.85 134.862 449.492 161.505C476.136 188.149 484.925 225.888 475.862 259.85V259.854C500.696 284.735 511.95 321.81 502.198 358.207C492.447 394.602 464.161 421.084 430.215 430.217C421.083 464.162 394.603 492.448 358.206 502.199C321.812 511.951 284.734 500.693 259.852 475.864C225.887 484.927 188.15 476.137 161.507 449.495C134.864 422.851 126.073 385.111 135.136 351.149C110.304 326.266 99.0496 289.192 108.801 252.795C118.552 216.4 146.84 189.918 180.784 180.785C189.917 146.841 216.396 118.553 252.794 108.802ZM374.292 407.145C374.292 411.271 372.092 415.086 368.517 417.148L283.723 466.102C302.487 480.585 327.555 486.459 352.217 479.852C386.997 470.532 410.068 439.312 410.555 405.006V317.717C410.555 315.08 409.125 312.621 406.843 311.303L374.292 292.509V407.145ZM251.868 415.897C248.296 417.959 243.893 417.959 240.317 415.897L155.526 366.942C152.366 390.436 159.811 415.08 177.866 433.136H177.863C203.325 458.594 241.896 462.962 271.85 446.232L347.449 402.586C349.735 401.268 351.148 398.8 351.148 396.163V358.579L251.868 415.897ZM368.602 220.628C366.319 219.309 363.474 219.318 361.191 220.637L328.641 239.431L427.921 296.749C431.496 298.811 433.697 302.627 433.697 306.752V404.661C455.622 395.654 473.244 376.881 479.851 352.218C489.169 317.442 473.668 281.85 444.201 264.274L368.602 220.628ZM177.303 206.34C155.377 215.348 137.756 234.122 131.148 258.783C121.832 293.561 137.331 329.153 166.799 346.727L242.398 390.373C244.68 391.692 247.525 391.684 249.807 390.366L282.357 371.572L183.078 314.253C179.504 312.189 177.303 308.375 177.303 304.251V206.34ZM259.849 279.145V331.858L305.5 358.213L351.15 331.858V279.145L305.5 252.789L259.849 279.145ZM327.276 144.9C308.512 130.418 283.445 124.543 258.782 131.15C224.002 140.471 200.931 171.691 200.445 205.995V293.286C200.445 295.923 201.875 298.381 204.158 299.7L236.707 318.493V203.856C236.707 199.731 238.909 195.916 242.483 193.853L327.276 144.9ZM433.137 177.867C407.675 152.407 369.103 148.038 339.149 164.769L263.55 208.415C261.265 209.734 259.852 212.202 259.852 214.838V252.423L359.132 195.105C362.703 193.041 367.108 193.041 370.682 195.105L455.473 244.06C458.635 220.567 451.189 195.922 433.135 177.867H433.137Z"
        />
      </svg>
    )
  }
  return (
    <svg width={size} height={size} viewBox="0 0 256 257" fill="currentColor" aria-hidden="true">
      <path d="m50.228 170.321 50.357-28.257.843-2.463-.843-1.361h-2.462l-8.426-.518-28.775-.778-24.952-1.037-24.175-1.296-6.092-1.297L0 125.796l.583-3.759 5.12-3.434 7.324.648 16.202 1.101 24.304 1.685 17.629 1.037 26.118 2.722h4.148l.583-1.685-1.426-1.037-1.101-1.037-25.147-17.045-27.22-18.017-14.258-10.37-7.713-5.25-3.888-4.925-1.685-10.758 7-7.713 9.397.649 2.398.648 9.527 7.323 20.35 15.75L94.817 91.9l3.889 3.24 1.555-1.102.195-.777-1.75-2.917-14.453-26.118-15.425-26.572-6.87-11.018-1.814-6.61c-.648-2.723-1.102-4.991-1.102-7.778l7.972-10.823L71.42 0 82.05 1.426l4.472 3.888 6.61 15.101 10.694 23.786 16.591 32.34 4.861 9.592 2.592 8.879.973 2.722h1.685v-1.556l1.36-18.211 2.528-22.36 2.463-28.776.843-8.1 4.018-9.722 7.971-5.25 6.222 2.981 5.12 7.324-.713 4.73-3.046 19.768-5.962 30.98-3.889 20.739h2.268l2.593-2.593 10.499-13.934 17.628-22.036 7.778-8.749 9.073-9.657 5.833-4.601h11.018l8.1 12.055-3.628 12.443-11.342 14.388-9.398 12.184-13.48 18.147-8.426 14.518.778 1.166 2.01-.194 30.46-6.481 16.462-2.982 19.637-3.37 8.88 4.148.971 4.213-3.5 8.62-20.998 5.184-24.628 4.926-36.682 8.685-.454.324.519.648 16.526 1.555 7.065.389h17.304l32.21 2.398 8.426 5.574 5.055 6.805-.843 5.184-12.962 6.611-17.498-4.148-40.83-9.721-14-3.5h-1.944v1.167l11.666 11.406 21.387 19.314 26.767 24.887 1.36 6.157-3.434 4.86-3.63-.518-23.526-17.693-9.073-7.972-20.545-17.304h-1.36v1.814l4.73 6.935 25.017 37.59 1.296 11.536-1.814 3.76-6.481 2.268-7.13-1.297-14.647-20.544-15.1-23.138-12.185-20.739-1.49.843-7.194 77.448-3.37 3.953-7.778 2.981-6.48-4.925-3.436-7.972 3.435-15.749 4.148-20.544 3.37-16.333 3.046-20.285 1.815-6.74-.13-.454-1.49.194-15.295 20.999-23.267 31.433-18.406 19.702-4.407 1.75-7.648-3.954.713-7.064 4.277-6.286 25.47-32.405 15.36-20.092 9.917-11.6-.065-1.686h-.583L44.07 198.125l-12.055 1.555-5.185-4.86.648-7.972 2.463-2.593 20.35-13.999-.064.065Z" />
    </svg>
  )
}

function renderInline(line: string, onOpenUrl: (url: string) => void): ReactNode[] {
  // Never render remote markdown images (`![alt](url)`) so answers cannot leak data via image loads.
  const pattern = /!\[([^\]]*)\]\(([^)]+)\)|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*/g
  const parts: ReactNode[] = []
  let cursor = 0
  let match: RegExpExecArray | null
  let key = 0
  while ((match = pattern.exec(line)) !== null) {
    if (match.index > cursor) parts.push(line.slice(cursor, match.index))
    if (match[1] !== undefined && match[2] !== undefined) {
      parts.push(<span key={key++} className="chat-meta-chip">{`Image omitted: ${match[1] || 'remote'}`}</span>)
    } else if (match[3] !== undefined && match[4] !== undefined) {
      const targetUrl = match[4]
      parts.push(
        <button key={key++} type="button" className="chat-link" title={targetUrl} onClick={() => onOpenUrl(targetUrl)}>
          {match[3]}
        </button>
      )
    } else if (match[5] !== undefined) {
      parts.push(<code key={key++}>{match[5]}</code>)
    } else if (match[6] !== undefined) {
      parts.push(<strong key={key++}>{match[6]}</strong>)
    }
    cursor = match.index + match[0].length
  }
  if (cursor < line.length) parts.push(line.slice(cursor))
  return parts
}

function SafeMarkdown({ text, onOpenUrl }: { text: string; onOpenUrl: (url: string) => void }) {
  const blocks: ReactNode[] = []
  const lines = text.split('\n')
  let lineIndex = 0
  let key = 0
  while (lineIndex < lines.length) {
    const line = lines[lineIndex]
    if (line.startsWith('```')) {
      const codeLines: string[] = []
      lineIndex++
      while (lineIndex < lines.length && !lines[lineIndex].startsWith('```')) {
        codeLines.push(lines[lineIndex])
        lineIndex++
      }
      lineIndex++
      blocks.push(
        <pre key={key++}>
          <code>{codeLines.join('\n')}</code>
        </pre>
      )
      continue
    }
    if (/^#{1,3}\s+/.test(line)) {
      blocks.push(<h4 key={key++}>{renderInline(line.replace(/^#{1,3}\s+/, ''), onOpenUrl)}</h4>)
      lineIndex++
      continue
    }
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = []
      while (lineIndex < lines.length && /^\s*[-*•]\s+/.test(lines[lineIndex])) {
        items.push(lines[lineIndex].replace(/^\s*[-*•]\s+/, ''))
        lineIndex++
      }
      blocks.push(
        <ul key={key++}>
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInline(item, onOpenUrl)}</li>
          ))}
        </ul>
      )
      continue
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (lineIndex < lines.length && /^\s*\d+\.\s+/.test(lines[lineIndex])) {
        items.push(lines[lineIndex].replace(/^\s*\d+\.\s+/, ''))
        lineIndex++
      }
      blocks.push(
        <ol key={key++}>
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInline(item, onOpenUrl)}</li>
          ))}
        </ol>
      )
      continue
    }
    if (!line.trim()) {
      lineIndex++
      continue
    }
    const para: string[] = []
    while (lineIndex < lines.length && lines[lineIndex].trim() && !lines[lineIndex].startsWith('```') && !/^#{1,3}\s+/.test(lines[lineIndex]) && !/^\s*([-*•]|\d+\.)\s+/.test(lines[lineIndex])) {
      para.push(lines[lineIndex])
      lineIndex++
    }
    blocks.push(<p key={key++}>{renderInline(para.join(' '), onOpenUrl)}</p>)
  }
  return <div className="chat-md">{blocks}</div>
}

function useElapsedSeconds(active: boolean, startedAt: number): number {
  const [seconds, setSeconds] = useState(() => Math.max(0, Math.floor((Date.now() - startedAt) / 1000)))
  useEffect(() => {
    if (!active) return
    const update = () => setSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)))
    update()
    const timer = window.setInterval(update, 1000)
    return () => window.clearInterval(timer)
  }, [active, startedAt])
  return seconds
}

function renderUserTextWithMentions(text: string, mentions?: { id: ID; title: string; token?: string }[]): ReactNode {
  const tokens = [...new Set((mentions ?? []).map((entry) => entry.token).filter((token): token is string => !!token))].sort(
    (first, second) => second.length - first.length
  )
  if (!tokens.length) return text
  const pattern = new RegExp(`(^|\\s)(@(?:${tokens.map(escapeRegExp).join('|')}))(?=$|[\\s.,;:!?)\\]])`, 'g')
  const parts: ReactNode[] = []
  let last = 0
  let match: RegExpExecArray | null
  let key = 0
  while ((match = pattern.exec(text)) !== null) {
    const mentionStart = match.index + match[1].length
    if (mentionStart > last) parts.push(text.slice(last, mentionStart))
    parts.push(
      <span key={key++} className="chat-inline-mention">
        {match[2]}
      </span>
    )
    last = mentionStart + match[2].length
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

function TraceCluster({
  steps,
  isActive,
  elapsedSec,
  durationMs,
  onZoomShot
}: {
  steps: Extract<AiChatBlock, { kind: 'thinking' | 'tool' }>[]
  isActive: boolean
  elapsedSec: number
  durationMs?: number
  onZoomShot: (src: string) => void
}) {
  const [open, setOpen] = useState(isActive)
  const wasActiveRef = useRef(isActive)

  useEffect(() => {
    if (isActive && !wasActiveRef.current) setOpen(true)
    if (!isActive && wasActiveRef.current) setOpen(false)
    wasActiveRef.current = isActive
  }, [isActive])

  return (
    <details className={`chat-trace${isActive ? ' active' : ''}`} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        {isActive ? (
          <span className="chat-pulse-dots" aria-hidden="true">
            <span />
            <span />
          </span>
        ) : null}
        <span className="chat-trace-label">{traceSummaryLabel(steps, isActive, elapsedSec, durationMs)}</span>
        <span className="chat-disclosure-chevron">
          <Icon name="chevron" size={11} stroke={2} />
        </span>
      </summary>
      <div className="chat-trace-body">
        {steps.map((step) => {
          if (step.kind === 'thinking') {
            return (
              <div key={step.id} className="chat-trace-item chat-thinking">
                <div className="chat-thinking-body">{step.text}</div>
              </div>
            )
          }
          const tool = step.tool
          const label = friendlyToolLabel(tool.name)
          const detail = describeToolDetail(tool)
          return (
            <div key={step.id} className={`chat-trace-item chat-tool-detail ${tool.status}`}>
              <div className="chat-trace-tool-head">
                <span className="chat-step-ico">
                  {tool.status === 'running' ? (
                    <span className="chat-spinner" />
                  ) : tool.status === 'done' ? (
                    <Icon name="check" size={11} stroke={2.4} />
                  ) : (
                    <Icon name="x" size={11} stroke={2.4} />
                  )}
                </span>
                <span className="chat-step-label">{label.title}</span>
                <span className="chat-step-tag">{label.raw}</span>
              </div>
              {detail ? <div className="chat-trace-detail">{detail}</div> : null}
              {tool.screenshot ? (
                <button
                  type="button"
                  className="chat-shot-btn"
                  title="View full screenshot"
                  aria-label="View full screenshot"
                  onClick={() => onZoomShot(tool.screenshot!)}
                >
                  <img className="chat-shot-thumb" src={tool.screenshot} alt="Screenshot captured by assistant" />
                </button>
              ) : null}
              {tool.status === 'error' && tool.output ? <div className="chat-tool-io">{tool.output}</div> : null}
            </div>
          )
        })}
      </div>
    </details>
  )
}

export function MessageItem({
  message,
  canRetry,
  latestTurn,
  sendOp,
  onZoomShot
}: {
  message: AiChatMessage
  canRetry: boolean
  latestTurn: boolean
  sendOp: (op: AiChatOp) => void
  onZoomShot: (src: string) => void
}) {
  const [copied, setCopied] = useState(false)
  const [userExpanded, setUserExpanded] = useState(false)
  const copiedTimerRef = useRef<number | undefined>(undefined)
  const usage = formatUsage(message)
  const blocks = useMemo(() => resolvedBlocks(message), [message])
  const segments = useMemo(() => groupBlocks(blocks), [blocks])
  const elapsedSec = useElapsedSeconds(!!message.pending, message.createdAt)
  const isLongUser = message.role === 'user' && (message.text.length > 480 || message.text.split('\n').length > 8)

  useEffect(() => () => window.clearTimeout(copiedTimerRef.current), [])

  const copyAnswer = () => {
    sendOp({ kind: 'copyText', text: message.text })
    setCopied(true)
    window.clearTimeout(copiedTimerRef.current)
    copiedTimerRef.current = window.setTimeout(() => setCopied(false), 1600)
  }

  return (
    <div className={`chat-msg ${message.role}${latestTurn ? ' latest-turn' : ''}`}>
      <div className="chat-bubble">
        {message.mentions?.some((entry) => !entry.token) || message.selectionPreview ? (
          <div className="chat-meta-chips">
            {message.mentions
              ?.filter((mention) => !mention.token)
              .map((mention) => (
                <span key={mention.id} className="chat-meta-chip">
                  <Icon name="globe" size={11} />
                  <span>{`@${mention.title.slice(0, 32)}`}</span>
                </span>
              ))}
            {message.selectionPreview ? (
              <span className="chat-meta-chip">
                <Icon name="note" size={11} />
                <span>{`“${message.selectionPreview.slice(0, 38)}…”`}</span>
              </span>
            ) : null}
          </div>
        ) : null}

        {message.role === 'user' ? (
          <>
            <div className={`chat-user-text${isLongUser && !userExpanded ? ' clamped' : ''}`}>
              {renderUserTextWithMentions(message.text, message.mentions)}
            </div>
            {isLongUser ? (
              <button type="button" className="chat-user-more" onClick={() => setUserExpanded((prev) => !prev)}>
                {userExpanded ? 'Show less' : 'Show full message'}
              </button>
            ) : null}
          </>
        ) : segments.length > 0 ? (
          <div className="chat-timeline">
            {segments.map((segment, segIndex) =>
              segment.kind === 'text' ? (
                <SafeMarkdown key={segment.id} text={segment.text} onOpenUrl={(url) => sendOp({ kind: 'openUrl', url })} />
              ) : (
                <TraceCluster
                  key={segment.id}
                  steps={segment.steps}
                  isActive={!!message.pending && segIndex === segments.length - 1}
                  elapsedSec={elapsedSec}
                  durationMs={message.usage?.durationMs}
                  onZoomShot={onZoomShot}
                />
              )
            )}
          </div>
        ) : message.pending ? (
          <div className="chat-thinking-placeholder">
            <span className="chat-pulse-dots" aria-hidden="true">
              <span />
              <span />
            </span>
            {elapsedSec > 0 ? <span>{`Thinking ${elapsedSec}s`}</span> : null}
          </div>
        ) : null}

        {message.error ? (
          <div className="chat-error">
            <span>{message.error}</span>
            {canRetry ? (
              <button type="button" className="chat-btn" onClick={() => sendOp({ kind: 'retry' })}>
                Retry
              </button>
            ) : null}
          </div>
        ) : null}

        {message.role === 'assistant' && !message.pending && (message.text || message.interrupted) ? (
          <div className="chat-msg-foot">
            <span title={usage.detail}>{[usage.text, message.interrupted ? 'Stopped' : undefined].filter(Boolean).join(' · ')}</span>
            {message.text ? (
              <button type="button" className="chat-copy-btn" onClick={copyAnswer} title={copied ? 'Copied' : 'Copy answer'} aria-label={copied ? 'Copied' : 'Copy answer'}>
                <Icon name={copied ? 'check' : 'copy'} size={13} />
                {copied ? <span>Copied</span> : null}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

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
  const testId =
    permission.kind === 'act-upgrade' ? 'ai-chat-act-upgrade' : permission.kind === 'page-approval' ? 'ai-chat-page-approval' : 'ai-chat-tool-approval'
  const iconName = permission.kind === 'act-upgrade' ? 'sparkle' : permission.kind === 'page-approval' && !permission.sensitive ? 'globe' : 'shield'

  return (
    <div className={`chat-dock-card${permission.sensitive || permission.kind === 'tool' ? ' sensitive' : ''}`} data-testid={testId}>
      <div className="chat-dock-head">
        <span className="chat-dock-ico" aria-hidden="true">
          <Icon name={iconName} size={14} />
        </span>
        <div className="chat-dock-title">
          {permission.kind === 'act-upgrade' ? (
            <>
              <span>Allow acting in</span>
              <span className="chat-space-dot" aria-hidden="true" />
              <span>{`${permission.spaceName ?? spaceName}?`}</span>
            </>
          ) : permission.kind === 'page-approval' ? (
            <span>{permission.summary}</span>
          ) : (
            <span>Allow local tool access?</span>
          )}
        </div>
        {(pendingCount ?? 0) > 1 ? <span className="chat-rec-pill">{`1 of ${pendingCount}`}</span> : null}
      </div>

      {permission.kind === 'act-upgrade' ? (
        <div className="chat-dock-sub">
          {`${friendlyToolLabel(permission.toolName).title}${permission.summary && permission.summary !== permission.toolName ? ` · ${permission.summary}` : ''}`}
        </div>
      ) : permission.kind === 'tool' ? (
        <div className="chat-dock-sub">{`${permission.toolName}: ${permission.summary}`}</div>
      ) : null}

      <div className="chat-dock-actions">
        {permission.kind === 'act-upgrade' ? (
          <>
            <button type="button" className="chat-btn primary" onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: true, scope: 'space' })}>
              {`Allow in ${permission.spaceName ?? spaceName}`}
            </button>
            <button type="button" className="chat-btn" onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: true, scope: 'once' })}>
              Allow once
            </button>
            <button type="button" className="chat-btn ghost" onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: false })}>
              Not now
            </button>
          </>
        ) : permission.kind === 'page-approval' ? (
          <>
            {permission.site ? (
              <button
                type="button"
                className="chat-btn primary"
                disabled={allowReadyId !== permission.id}
                onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: true, scope: 'site' })}
              >
                {`Allow on ${permission.site}`}
              </button>
            ) : null}
            <button
              type="button"
              className="chat-btn"
              disabled={allowReadyId !== permission.id}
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
            <button type="button" className="chat-btn primary" onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: true })}>
              Allow
            </button>
            <button type="button" className="chat-btn ghost" onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: false })}>
              Not now
            </button>
          </>
        )}
      </div>

      {permission.kind === 'page-approval' ? (
        <div className="chat-dock-foot">
          <span>Esc to deny</span>
          <button
            type="button"
            className="chat-dock-link"
            disabled={allowReadyId !== permission.id}
            onClick={() => sendOp({ kind: 'answerPermission', id: permission.id, allow: true, scope: 'everything' })}
          >
            Allow all for 30 min
          </button>
        </div>
      ) : null}
    </div>
  )
}
