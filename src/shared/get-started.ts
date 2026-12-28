import type { CommandId } from './keymap.ts'
import type { PersistedState } from './types.ts'

export const GET_STARTED: CommandId[] = ['importArc', 'setDefaultBrowser', 'tour', 'newSpace']

const STEPS_AT_A_TIME = 2

export const GET_STARTED_SECTION = 'Get started'

export const WORTH_KNOWING: { id: CommandId; label: string }[] = [
  { id: 'toggleSidebar', label: 'Hide the sidebar' },
  { id: 'togglePin', label: 'Pin a tab' },
  { id: 'space1', label: 'Switch space' }
]

/** A suggestion leaves once it was used; being the default browser or having a second space counts however it came about. */
export function stillToStart(used: readonly string[], facts: { isDefaultBrowser: boolean | undefined; spaceCount: number }): CommandId[] {
  return GET_STARTED.filter((id) => {
    if (used.includes(id)) return false
    if (id === 'setDefaultBrowser') return facts.isDefaultBrowser === false
    if (id === 'newSpace') return facts.spaceCount < 2
    return true
  }).slice(0, STEPS_AT_A_TIME)
}

const SUGGESTED = new Set<string>([...GET_STARTED, ...WORTH_KNOWING.map(({ id }) => id)])

/** False when it isn't a suggestion, or was used before. */
export function markGetStartedUsed(state: Pick<PersistedState, 'getStartedUsed'>, command: string): boolean {
  const used = state.getStartedUsed ?? []
  const id = command.replace(/^space\d$/, 'space1')
  if (!SUGGESTED.has(id) || used.includes(id)) return false
  state.getStartedUsed = [...used, id]
  return true
}
