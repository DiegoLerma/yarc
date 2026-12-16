import { objectSchema, type AgentTool } from '../net/agent-server'

export const PANEL_ONLY_TOOLS: AgentTool[] = [
  {
    name: 'request_access',
    description:
      'Opens an interactive approval card in YARC’s chat panel asking the user to upgrade permissions for this chat. ' +
      'Call with level="act" when Space access is "read" and the user asks you to click, type, navigate, open/organize tabs, or create a Bend. ' +
      'Call with level="computer" when Computer access is "browser-only" and the user asks you to run terminal commands, read/edit local files, or use external MCP tools.',
    inputSchema: objectSchema(
      {
        level: {
          type: 'string',
          enum: ['act', 'computer'],
          description: '"act" to act on browser tabs in this Space, or "computer" to enable local files, terminal commands, and external MCP tools.'
        },
        reason: {
          type: 'string',
          description: 'Brief plain-language reason shown as a quote on the approval card (what you will do once approved).'
        }
      },
      ['level', 'reason']
    )
  }
]

const PANEL_ONLY_NAMES = new Set(PANEL_ONLY_TOOLS.map((tool) => tool.name))

export const isPanelOnlyTool = (name: string): boolean => PANEL_ONLY_NAMES.has(name)

export function sanitizeAccessReason(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160)
}

const PANEL_ACTION_LABELS: Record<string, string> = {
  click: 'Clicking on page…',
  type: 'Typing on page…',
  drag: 'Dragging element…',
  scroll: 'Scrolling page…',
  write_bend: 'Creating Bend…',
  select_tab: 'Switching tab…',
  close_tab: 'Closing tab…',
  pin_tab: 'Organizing tabs…',
  move_tab: 'Organizing tabs…',
  split: 'Organizing tabs…'
}

const hostOf = (raw: unknown): string | undefined => {
  try {
    return typeof raw === 'string' && raw ? new URL(raw).hostname.replace(/^www\./, '') : undefined
  } catch {
    return undefined
  }
}

export function panelActionLabel(name: string, args: Record<string, unknown>): string {
  if (name === 'navigate') {
    const host = hostOf(args.url)
    if (host) return `Navigating to ${host}…`
    if (args.go === 'back') return 'Going back…'
    if (args.go === 'forward') return 'Going forward…'
    if (args.go === 'reload') return 'Reloading page…'
    return 'Navigating…'
  }
  if (name === 'open_tab') {
    const host = hostOf(args.url)
    return host ? `Opening ${host}…` : 'Opening tab…'
  }
  if (name === 'press_key') return `Pressing ${String(args.key ?? 'key')}…`
  return Object.hasOwn(PANEL_ACTION_LABELS, name) ? PANEL_ACTION_LABELS[name] : 'Acting on page…'
}
