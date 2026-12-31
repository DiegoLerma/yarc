import { randomUUID } from 'node:crypto'
import { agentSpaces, spaceAccessFor, untrusted, type AgentScope } from '../../shared/agent'
import { bendParts, LARGEST_CODE, newBend, validBend, type Bend } from '../../shared/bends'
import { objectSchema, type AgentContent, type AgentTool } from '../net/agent-server'
import type { Browser } from '../browser'

export const BEND_TOOLS: AgentTool[] = [
  { name: 'list_bends', description: 'Bends (per-site changes: look, zaps that hide parts, styles, a script) that apply in the spaces you may read.', inputSchema: objectSchema({}) },
  { name: 'read_bend', description: 'One Bend in full, as YARC stores it.', inputSchema: objectSchema({ id: { type: 'string' } }, ['id']) },
  {
    name: 'write_bend',
    description:
      'Creates a Bend (no id) or changes one whose spaces you may all act in. Give only the fields to change: name, sites (hosts like "example.com"), on, look, zaps ([{selector, mode: hide|blur|dim}]), css, script ({code, runAt: start|ready|idle}). ' +
      'A script you write stays off until the user reads and allows it in YARC. Styles you write load nothing from other sites until the user allows them.',
    inputSchema: objectSchema({ id: { type: 'string' }, space_id: { type: 'string', description: 'For a new Bend: the space it applies in. Default: every space you may act in.' }, name: { type: 'string' }, sites: { type: 'array', items: { type: 'string' } }, on: { type: 'boolean' }, look: { type: 'object' }, zaps: { type: 'array' }, css: { type: 'string' }, script: { type: 'object' } })
  }
]

const WRITABLE = ['name', 'sites', 'on', 'look', 'zaps', 'css', 'script'] as const

export class AgentBends {
  private readonly browser: Browser

  constructor(browser: Browser) {
    this.browser = browser
  }

  /** An empty list of spaces means every space, so it counts only when the app may reach every one; a Bend for incognito windows reaches pages no space shares. */
  private within(bend: Bend, level: 'read' | 'act', scope: AgentScope): boolean {
    if (level === 'act' && bend.when.incognito) return false
    if (level === 'act' && scope.kind === 'space' && bend.when.spaces.length === 0) return false
    const allowed = new Set(agentSpaces(this.browser.state, scope).filter((space) => level === 'read' || spaceAccessFor(space, scope) === 'act').map((space) => space.id))
    const spaces = bend.when.spaces.length ? bend.when.spaces : this.browser.state.spaces.map((space) => space.id)
    return level === 'read' ? spaces.some((id) => allowed.has(id)) : spaces.every((id) => allowed.has(id))
  }

  run(name: string, args: Record<string, unknown>, scope: AgentScope): AgentContent[] {
    const library = this.browser.bends
    const fenced = (value: string): AgentContent[] => [{ type: 'text', text: untrusted(value, randomUUID()) }]
    if (name === 'list_bends') {
      const rows = library.all().filter((bend) => this.within(bend, 'read', scope)).map((bend) => ({ id: bend.id, name: bend.name, sites: bend.sites, on: bend.on, has: bendParts(bend), writable: this.within(bend, 'act', scope) }))
      return fenced(JSON.stringify(rows, null, 1))
    }
    if (name === 'read_bend') {
      const bend = library.get(String(args.id ?? ''))
      if (!bend || !this.within(bend, 'read', scope)) throw new Error('No such Bend in the spaces you may read. Use list_bends.')
      const { from: _from, order: _order, ...shown } = bend
      const visible = scope.kind === 'space' ? { ...shown, when: { ...shown.when, spaces: shown.when.spaces.filter((id) => id === scope.spaceId) } } : shown
      return fenced(JSON.stringify(visible, null, 1))
    }
    return this.write(args, scope)
  }

  private write(args: Record<string, unknown>, scope: AgentScope): AgentContent[] {
    const library = this.browser.bends
    if (scope.kind === 'space' && args.space_id && String(args.space_id) !== scope.spaceId) {
      throw new Error('This session can only write Bends for its own space.')
    }
    const targetSpaceId = scope.kind === 'space' ? scope.spaceId : args.space_id ? String(args.space_id) : undefined
    const acting = agentSpaces(this.browser.state, scope).filter((space) => spaceAccessFor(space, scope) === 'act' && (!targetSpaceId || space.id === targetSpaceId))
    const before = args.id ? library.get(String(args.id)) : undefined
    if (args.id && (!before || !this.within(before, 'act', scope))) throw new Error('No such Bend that you may change: every space it applies in must allow acting.')
    if (!before && !acting.length) {
      throw new Error(
        scope.kind === 'space'
          ? 'This space does not allow acting. Allow Act for this space in YARC.'
          : 'No space you may act in. The user can allow it per space in YARC’s Settings → AI Apps.'
      )
    }
    const base = before ?? { ...newBend(randomUUID(), '', library.nextOrder()), network: [], when: { spaces: acting.map((space) => space.id), appearance: 'any' as const, frames: false, incognito: false } }
    const code = (args.script as { code?: unknown } | null)?.code
    if (args.script !== undefined && (typeof code !== 'string' || !code.trim())) throw new Error('A script needs its code: {code, runAt}.')
    if ([args.css, code].some((text) => typeof text === 'string' && text.length > LARGEST_CODE))
      throw new Error(`Styles and a script can each be at most ${LARGEST_CODE} characters.`)
    const given = Object.fromEntries(WRITABLE.filter((field) => args[field] !== undefined).map((field) => [field, args[field]]))
    const script = given.script as { code?: unknown; runAt?: unknown } | undefined
    const unchanged = (asked: { code?: unknown; runAt?: unknown }) => !!base.script && asked.code === base.script.code && (asked.runAt ?? 'idle') === base.script.runAt
    const changed = validBend({
      ...base,
      ...given,
      ...(script ? { script: { code: script.code, runAt: script.runAt ?? 'idle', on: unchanged(script) && !!base.script?.on } } : {}),
      ...(given.css !== undefined && given.css !== base.css ? { network: [] } : {}),
      by: base.by || 'an AI app'
    })
    if (!changed) throw new Error('That isn’t a Bend YARC can keep: check the fields.')
    library.replace({ ...changed, when: base.when, from: before?.from, order: base.order })
    const scriptWaits = !!script && !unchanged(script)
    return [{ type: 'text', text: `${before ? 'Changed' : 'Made'} Bend ${changed.id}.${scriptWaits ? ' Its script is off until the user reads it and turns it on in YARC’s Bend editor.' : ''}` }]
  }
}
