import type { WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { actableItem, agentSpaces, readableArchive, rowLimit, untrusted, type AgentScope } from '../../shared/agent'
import { MAX_PANES, paneIds, splitOf } from '../../shared/split'
import { findItem } from '../../shared/tree'
import type { ID } from '../../shared/types'
import { objectSchema, type AgentContent, type AgentTool } from '../net/agent-server'
import type { Browser } from '../browser'

const tabId = { tab_id: { type: 'string', description: 'A tab id from list_tabs.' } }

export const ORGANISE_TOOLS: AgentTool[] = [
  { name: 'select_tab', description: 'Shows a tab in the user’s window, switching to its space.', inputSchema: objectSchema(tabId, ['tab_id']) },
  { name: 'close_tab', description: 'Closes a Today tab; it goes to the archive like any closed tab. Pinned tabs are the user’s and can’t be closed.', inputSchema: objectSchema(tabId, ['tab_id']) },
  { name: 'pin_tab', description: 'Pins a Today tab, or unpins one you pinned back to Today. Tabs the user pinned stay pinned.', inputSchema: objectSchema({ ...tabId, pinned: { type: 'boolean' } }, ['tab_id', 'pinned']) },
  { name: 'move_tab', description: 'Moves a tab to another space of the same profile that you may act in.', inputSchema: objectSchema({ ...tabId, space_id: { type: 'string' } }, ['tab_id', 'space_id']) },
  {
    name: 'split',
    description: 'Shows two tabs of one space side by side, or, without with_tab_id, takes a tab out of its split.',
    inputSchema: objectSchema({ ...tabId, with_tab_id: { type: 'string' } }, ['tab_id'])
  },
  { name: 'search_archive', description: 'Tabs closed or archived from the spaces you may read. Matches title or URL.', inputSchema: objectSchema({ query: { type: 'string' }, limit: { type: 'number', description: 'Default 30.' } }, ['query']) }
]

const done = (value: string): AgentContent[] => [{ type: 'text', text: value }]

export class AgentOrganise {
  private readonly browser: Browser
  private readonly pinnedByApps = new Set<ID>()

  constructor(browser: Browser) {
    this.browser = browser
  }

  run(name: string, args: Record<string, unknown>, scope: AgentScope, isBusyElsewhere: (page: WebContents) => boolean): AgentContent[] {
    if (name === 'search_archive') return this.searchArchive(String(args.query ?? ''), rowLimit(args.limit), scope)
    const id = String(args.tab_id ?? '')
    const allowed = this.actable(id, scope)
    const state = this.browser.state
    if (name === 'select_tab') {
      this.browser.activate(id, false)
      return done(`Showing tab ${id}.`)
    }
    if (name === 'close_tab') {
      if (findItem(state, id)?.loc.kind !== 'today') throw new Error('Only Today tabs can be closed; pinned tabs are the user’s.')
      this.browser.closeTabById(id)
      return done(`Closed tab ${id}; it is in the archive.`)
    }
    if (name === 'pin_tab') {
      const pinned = findItem(state, id)?.loc.kind === 'pinned'
      if (pinned && !args.pinned && !this.pinnedByApps.has(id)) throw new Error('Only a tab you pinned can be unpinned; the others are the user’s.')
      if (pinned !== !!args.pinned) this.browser.tabs.togglePin(id)
      if (args.pinned && !pinned) this.pinnedByApps.add(id)
      else if (!args.pinned) this.pinnedByApps.delete(id)
      return done(args.pinned ? `Tab ${id} is pinned.` : `Tab ${id} is in Today.`)
    }
    if (name === 'move_tab') {
      if (scope.kind === 'space' && args.space_id !== scope.spaceId) throw new Error('This session can only act inside its own space.')
      const target = agentSpaces(state, scope).find((space) => space.id === args.space_id && space.agentAccess === 'act')
      if (!target) throw new Error('No space with that id you may act in. Use list_spaces.')
      if (target.profileId !== allowed.space.profileId) throw new Error('Tabs move only between spaces of one profile: another profile is signed in to other accounts.')
      const live = this.browser.live.get(id)
      if (live && !live.destroyed && isBusyElsewhere(live.wc)) throw new Error('Another AI session is using this tab.')
      const main = this.browser.cur?.blank ? this.browser.preferredMainWindow() : undefined
      if (main) this.browser.inWin(main, () => this.browser.tabs.moveToSpace(id, target.id))
      else this.browser.tabs.moveToSpace(id, target.id)
      return done(`Moved tab ${id} to ${target.name}.`)
    }
    if (!args.with_tab_id) {
      const holder = this.browser.blankWindowHolding(id)
      if (holder) {
        this.browser.inWin(holder, () => {
          if (splitOf(this.browser.space.splits, id)) this.browser.splits.separateFromSplit(id)
        })
      } else {
        let main = this.browser.preferredMainWindow()
        if (!main) {
          this.browser.ensureWindow()
          main = this.browser.preferredMainWindow()
        }
        if (main) {
          this.browser.inWin(main, () => {
            if (splitOf(allowed.space.splits, id)) this.inSpaceOf(id, () => this.browser.splits.separateFromSplit(id))
          })
        }
      }
      return done(`Tab ${id} is on its own.`)
    }
    const partner = String(args.with_tab_id)
    if (partner === id || this.actable(partner, scope).space.id !== allowed.space.id) throw new Error('Split takes two different tabs of one space.')
    const holderId = this.browser.blankWindowHolding(id)
    const holderPartner = this.browser.blankWindowHolding(partner)
    if (holderId !== holderPartner) throw new Error('Both tabs must be in the same window to split.')
    const owner = holderId ?? this.browser.preferredMainWindow()
    if (!owner) {
      this.browser.ensureWindow()
      const created = this.browser.preferredMainWindow()!
      this.runSplitIn(created, allowed.space.id, partner, id)
    } else {
      this.runSplitIn(owner, allowed.space.id, partner, id)
    }
    return done(`Tabs ${partner} and ${id} are side by side.`)
  }

  private runSplitIn(window: NonNullable<Browser['cur']>, spaceId: ID, partner: ID, id: ID): void {
    let overflow = false
    this.browser.inWin(window, () => {
      const splits = window.blank ? this.browser.space.splits : (this.browser.store.space(spaceId)?.splits ?? [])
      const target = splitOf(splits, partner)
      const panes = target ? paneIds(target.root) : [partner]
      if (panes.length >= MAX_PANES && !panes.includes(id)) {
        overflow = true
        return
      }
      this.inSpaceOf(partner, () => this.browser.splits.splitWith(id))
    })
    if (overflow) throw new Error(`Tab ${partner} is in a split of ${MAX_PANES} tabs already.`)
  }

  private actable(id: ID, scope: AgentScope) {
    const allowed = actableItem(this.browser.state, id, scope)
    if (!allowed) throw new Error(`No tab ${id} in a space you may act in. Use list_tabs.`)
    return allowed
  }

  /** Splits act on the selected tab of the window's space. */
  private inSpaceOf(id: ID, change: () => void): void {
    this.browser.activate(id, false)
    change()
  }

  private searchArchive(query: string, limit: number, scope: AgentScope): AgentContent[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const rows = readableArchive(this.browser.state, scope)
      .filter((entry) => words.every((word) => `${entry.title} ${entry.url}`.toLowerCase().includes(word)))
      .slice(0, limit)
      .map((entry) => ({ url: entry.url, title: entry.title, space_id: entry.spaceId, archived: new Date(entry.archivedAt).toISOString() }))
    return [{ type: 'text', text: untrusted(JSON.stringify(rows, null, 1), randomUUID()) }]
  }
}
