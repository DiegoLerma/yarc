import type { LoadURLOptions, PostBody, WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { actableItem, AGENT_KEYS, type AgentSpaceScope, type AxNode, AGENT_TOUCH_MS, agentSpaces, agentTabs, axLines, findInPage, historyReadable, isWebUrl, matchesRoleAndText, rowLimit, pageNotices, pageText, pageTree, readableItem, spaceAccess, untrusted } from '../../shared/agent'
import type { AgentAccess, ID } from '../../shared/types'
import { clickAt, dragBetween, isGuarded, isSecretField, pressKey, scrollBy } from '../core/page-control'
import { typeInto, type TypeOptions } from '../core/page-typing'
import { accessibilityTree, elementChain, elementState, secretFieldRefs, selectorsFor, viewportShot, type ElementState, type InspectedNode } from '../core/page-devtools'
import { objectSchema, type AgentContent, type AgentTool } from '../net/agent-server'
import type { Browser } from '../browser'
import type { AgentApprovals } from './agent-approvals'
import { AgentBends, BEND_TOOLS } from './agent-bends'
import { AgentOrganise, ORGANISE_TOOLS } from './agent-organise'

const LOAD_WAIT_MS = 15_000
const SETTLE_MS = 400
const WAIT_FOR_MAX_MS = 30_000
const tabId = { tab_id: { type: 'string', description: 'A tab id from list_tabs.' } }
const ref = { ref: { type: 'number', description: 'A ref from read_page or find.' } }

export const AGENT_TOOLS: AgentTool[] = [
  { name: 'list_spaces', description: 'The YARC spaces the user lets you into: id, name, profile, access (read, or act: open, navigate, click and type too), and which one is in front.', inputSchema: objectSchema({}) },
  { name: 'list_tabs', description: 'Tabs in those spaces (pinned, with their folder, and Today): id, url, title, whether loaded and selected.', inputSchema: objectSchema({ space_id: { type: 'string', description: 'Only this space.' } }) },
  { name: 'read_page', description: "A tab's page as a compact accessibility tree (controls include ref, value, and states like checked/selected/disabled/invalid), or its visible text.", inputSchema: objectSchema({ ...tabId, mode: { type: 'string', enum: ['tree', 'text'] }, max_chars: { type: 'number', description: 'Default 40000 for text, 20000 for tree.' }, offset: { type: 'number', description: 'Character offset when output was truncated. Default 0.' } }, ['tab_id']) },
  { name: 'inspect', description: 'Live element state (href, value, checked), CSS selectors for Bends (with match counts), and ancestors with tag, id, classes, background and colour.', inputSchema: objectSchema({ ...tabId, ...ref, levels: { type: 'number', description: 'Ancestors to include, default 6.' } }, ['tab_id', 'ref']) },
  { name: 'find', description: 'Elements whose role, text, value, or link URL contains every word of the query (links include URL).', inputSchema: objectSchema({ ...tabId, query: { type: 'string' } }, ['tab_id', 'query']) },
  { name: 'screenshot', description: "A PNG of what the tab's page shows, one pixel per CSS pixel. Only for a tab on screen in a YARC window.", inputSchema: objectSchema(tabId, ['tab_id']) },
  { name: 'search_history', description: 'Pages visited before, from the profiles whose every space you may read. Matches title or URL.', inputSchema: objectSchema({ query: { type: 'string' }, limit: { type: 'number', description: 'Default 30.' } }, ['query']) },
  { name: 'open_tab', description: 'Opens an http(s) URL as a new Today tab in a space you may act in and shows it. Going to a new site after you read something can wait for the user’s yes.', inputSchema: objectSchema({ url: { type: 'string' }, space_id: { type: 'string', description: 'Default: the first space you may act in.' } }, ['url']) },
  { name: 'navigate', description: 'Loads an http(s) URL in a tab, or goes back, forward or reloads.', inputSchema: objectSchema({ ...tabId, url: { type: 'string' }, go: { type: 'string', enum: ['back', 'forward', 'reload'] } }, ['tab_id']) },
  { name: 'click', description: 'Clicks an element by ref, or a point in screenshot pixels.', inputSchema: objectSchema({ ...tabId, ...ref, x: { type: 'number' }, y: { type: 'number' } }, ['tab_id']) },
  {
    name: 'drag',
    description: 'Drags with the mouse held down from an element (from_ref) or a point (from_x, from_y) to an element (to_ref) or a point (to_x, to_y), in screenshot pixels: a slider, a sortable list, a line between two dots, drag and drop.',
    inputSchema: objectSchema(
      { ...tabId, from_ref: ref.ref, from_x: { type: 'number' }, from_y: { type: 'number' }, to_ref: ref.ref, to_x: { type: 'number' }, to_y: { type: 'number' } },
      ['tab_id']
    )
  },
  {
    name: 'type',
    description: 'Types into the field with this ref (clicks to focus, real keystrokes for short text). Use clear=true to replace text, commit ("tab"|"enter"|"blur") to confirm. Password/card fields ask first.',
    inputSchema: objectSchema(
      {
        ...tabId,
        ...ref,
        text: { type: 'string' },
        clear: { type: 'boolean', description: 'Clear existing text before typing.' },
        commit: { type: 'string', enum: ['tab', 'enter', 'blur'], description: 'Confirm after typing (e.g. "tab" for dates).' }
      },
      ['tab_id', 'ref', 'text']
    )
  },
  { name: 'press_key', description: `Presses one key in the tab: ${Object.keys(AGENT_KEYS).join(', ')}. No shortcuts.`, inputSchema: objectSchema({ ...tabId, key: { type: 'string', enum: Object.keys(AGENT_KEYS) } }, ['tab_id', 'key']) },
  { name: 'scroll', description: 'Scrolls the page up or down by about a screen.', inputSchema: objectSchema({ ...tabId, direction: { type: 'string', enum: ['up', 'down'] } }, ['tab_id', 'direction']) },
  {
    name: 'wait_for',
    description: 'Waits until loaded and, if given, `text` and/or an element with `role` (e.g. "option", "listbox", "dialog") appears. Max 30 s.',
    inputSchema: objectSchema(
      {
        ...tabId,
        text: { type: 'string', description: 'Case-insensitive text to wait for.' },
        role: { type: 'string', description: 'Accessibility role to wait for (e.g. "option", "dialog").' },
        timeout_ms: { type: 'number' }
      },
      ['tab_id']
    )
  },
  ...ORGANISE_TOOLS,
  ...BEND_TOOLS
]

const ACTS = ['open_tab', 'navigate', 'click', 'drag', 'type', 'press_key', 'scroll']
const ACT_TOOL_NAMES = new Set([...ACTS, 'select_tab', 'close_tab', 'pin_tab', 'move_tab', 'split', 'write_bend'])

export const isActTool = (name: string): boolean => ACT_TOOL_NAMES.has(name)

const PANEL_ACTION_LABELS: Record<string, string> = {
  click: 'Clicking on page…', type: 'Typing on page…', drag: 'Dragging element…', scroll: 'Scrolling page…', write_bend: 'Creating Bend…',
  select_tab: 'Switching tab…', close_tab: 'Closing tab…', pin_tab: 'Organizing tabs…', move_tab: 'Organizing tabs…', split: 'Organizing tabs…'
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

export interface AgentPanelAccessHost {
  effectiveSpaceAccess(spaceId: ID): AgentAccess | undefined
  canActInSpace(spaceId: ID): boolean
  holdOnceAct(spaceId: ID): () => void
}

const text = (value: string): AgentContent[] => [{ type: 'text', text: value }]
const fromPages = (value: string): AgentContent[] => text(untrusted(value, randomUUID()))
const gone = (id: ID, acting: boolean) => new Error(`No tab ${id} in a space you may ${acting ? 'act' : 'read'} in any more. Use list_tabs.`)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms).unref())

/** The load's error, if it failed; another navigation taking over (a redirect by script) isn't a failure. `onSettled` runs when `loadURL` itself settles, even after a timeout. */
async function load(page: WebContents, url: string, options?: LoadURLOptions, onSettled?: () => void): Promise<string | undefined> {
  const aborted = -3
  let pending: Promise<void>
  try { pending = page.loadURL(url, options) } catch (err) { onSettled?.(); return String((err as { message?: string })?.message ?? err) }
  const outcome = pending.then(
    () => undefined,
    (err: { errno?: number; message?: string }) => (err.errno === aborted ? undefined : String(err.message ?? err))
  )
  if (onSettled) void outcome.finally(onSettled)
  return Promise.race([outcome, sleep(LOAD_WAIT_MS).then(() => `still loading after ${LOAD_WAIT_MS / 1000} seconds`)])
}

function loaded(page: WebContents, waitMs = LOAD_WAIT_MS): Promise<void> {
  if (!page.isLoading() && page.getURL()) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      page.removeListener('did-stop-loading', done)
      resolve()
    }
    const timer = setTimeout(done, waitMs)
    page.on('did-stop-loading', done)
  })
}

export class AgentTools {
  private readonly browser: Browser
  private readonly approvals: AgentApprovals
  private readonly touched = new Map<ID, number>()
  private readonly bends: AgentBends
  private readonly organise: AgentOrganise
  private readonly panelHost: () => AgentPanelAccessHost | undefined

  constructor(browser: Browser, approvals: AgentApprovals, panelHost: () => AgentPanelAccessHost | undefined = () => undefined) {
    this.browser = browser
    this.approvals = approvals
    this.panelHost = panelHost
    this.bends = new AgentBends(browser)
    this.organise = new AgentOrganise(browser)
  }

  actedOn(id: ID): boolean {
    return Date.now() - (this.touched.get(id) ?? 0) < AGENT_TOUCH_MS
  }

  /** `live`: the call's app still waits and AI apps are still on; checked again after every wait, before anything happens in a page. */
  async run(name: string, args: Record<string, unknown>, client: string, live: () => boolean = () => true, scope?: AgentSpaceScope): Promise<AgentContent[]> {
    const has = (tools: AgentTool[]) => tools.some((tool) => tool.name === name)
    const result = has(BEND_TOOLS)
      ? this.bends.run(name, args, scope)
      : has(ORGANISE_TOOLS)
        ? this.organise.run(name, args, scope)
        : ACTS.includes(name)
          ? await this.act(name, args, client, live, scope)
          : await this.read(name, args, live, scope)
    if (name !== 'list_spaces') this.approvals.read(scope?.spaceId)
    return result
  }

  private visibleSpaces(scope?: AgentSpaceScope) {
    return agentSpaces(this.browser.state, scope)
  }

  private async read(name: string, args: Record<string, unknown>, live: () => boolean, scope?: AgentSpaceScope): Promise<AgentContent[]> {
    const state = this.browser.state
    if (name === 'list_spaces') {
      const spaces = this.visibleSpaces(scope).map((space) => ({ id: space.id, name: space.name, profile: state.profiles.find((profile) => profile.id === space.profileId)?.name, access: spaceAccess(space, scope), active: space.id === state.activeSpaceId }))
      return text(spaces.length ? JSON.stringify(spaces, null, 1) : 'The user hasn’t let you into any space. They can allow it per space in YARC’s Settings → AI Apps.')
    }
    if (name === 'list_tabs') {
      const spaces = this.visibleSpaces(scope).filter((space) => !args.space_id || space.id === args.space_id)
      const isLive = (id: ID) => this.browser.live.get(id)?.destroyed === false
      const rows = spaces.map((space) => ({ space: { id: space.id, name: space.name, access: spaceAccess(space, scope) }, tabs: agentTabs(state, space).map((tab) => ({ ...tab, loaded: isLive(tab.id), selected: space.activeItemId === tab.id })) }))
      return fromPages(JSON.stringify(rows, null, 1))
    }
    if (name === 'search_history') {
      const limit = rowLimit(args.limit)
      const profiles = state.profiles.filter((profile) => historyReadable(state, profile.id, scope))
      if (!profiles.length) return text('History is only offered for a profile whose every space you may read, and there is none.')
      const rows = profiles.flatMap((profile) => this.browser.profiles.history(profile.id).search(String(args.query ?? ''), limit).map((entry) => ({ url: entry.url, title: entry.title, visits: entry.visitCount, last: new Date(entry.lastVisit).toISOString() })))
      return fromPages(JSON.stringify(rows.slice(0, limit), null, 1))
    }
    const id = String(args.tab_id ?? '')
    const until = Date.now() + Math.min(Number(args.timeout_ms) || 10_000, WAIT_FOR_MAX_MS)
    const page = await this.page(id, false, name === 'wait_for' ? until - Date.now() : LOAD_WAIT_MS, scope)
    this.still(id, false, page, live, scope)
    // Each read is checked again once it's done: sharing may have stopped while the page was being read.
    const checked = <T>(result: T): T => {
      this.still(id, false, page, live, scope)
      return result
    }
    if (name === 'screenshot') {
      if (!this.browser.wins.some((window) => window.open && window.main.isShown(this.browser.live.get(id)!.view)))
        throw new Error('A screenshot needs the tab on screen in a YARC window (this one is in the background). Use read_page (includes field values and states) or select_tab first.')
      return checked([{ type: 'image', data: (await viewportShot(page)).toString('base64'), mimeType: 'image/png' }])
    }
    if (name === 'wait_for') return this.waitFor(id, page, String(args.text ?? ''), String(args.role ?? ''), until, live, scope)
    if (name === 'inspect') return checked(await this.inspect(page, Number(args.ref), Math.min(Math.max(Number(args.levels) || 6, 1), 20)))
    const nodes = checked(await accessibilityTree(page))
    const secrets = checked(await secretFieldRefs(page, nodes))
    if (name === 'find') return fromPages(findInPage(nodes, String(args.query ?? ''), 50, secrets))
    const defaultMax = args.mode === 'text' ? 40_000 : 20_000
    const maxChars = Math.max(Number(args.max_chars) || defaultMax, 500)
    const offset = Math.max(0, Math.floor(Number(args.offset) || 0))
    const body = args.mode === 'text' ? pageText(nodes, maxChars, offset, secrets) : pageTree(nodes, maxChars, offset, secrets)
    return fromPages(`${page.getURL()}\n${page.getTitle()}\n\n${body}`)
  }

  private async act(name: string, args: Record<string, unknown>, client: string, live: () => boolean, scope?: AgentSpaceScope): Promise<AgentContent[]> {
    if (name === 'open_tab') return this.openTab(String(args.url ?? ''), args.space_id ? String(args.space_id) : undefined, client, live, scope)
    const id = String(args.tab_id ?? '')
    const page = await this.page(id, true, LOAD_WAIT_MS, scope)
    this.still(id, true, page, live, scope)
    this.show(id, scope?.spaceId)
    if (!(await this.approvals.guard(page, client, scope?.spaceId))) throw new Error('YARC can’t watch this tab’s requests (its DevTools may be open), so it won’t act in it.')
    const assertActive = () => this.stillGuarded(id, page, live, scope)
    assertActive()
    if (name === 'navigate') {
      const url = String(args.url ?? '')
      if (url) {
        if (!isWebUrl(url)) throw new Error('Only http and https URLs.')
        const releaseNav = await this.approvals.allowForNavigation(page, { url, method: 'GET', navigation: true }, client, scope?.spaceId)
        if (!releaseNav) throw new Error('The user didn’t allow that.')
        let loadStarted = false
        try {
          assertActive()
          this.approvals.inputSent(page, scope?.spaceId)
          loadStarted = true
          const failed = await load(page, url, undefined, releaseNav)
          if (failed) throw new Error(`${url} didn’t load: ${failed}`)
        } finally { if (!loadStarted) releaseNav() }
      } else {
        this.approvals.inputSent(page, scope?.spaceId)
        if (args.go === 'back') page.navigationHistory.goBack()
        else if (args.go === 'forward') page.navigationHistory.goForward()
        else page.reload()
      }
    } else if (name === 'scroll') {
      this.approvals.inputSent(page, scope?.spaceId)
      await scrollBy(page, args.direction === 'up' ? -600 : 600, assertActive)
    } else if (name === 'drag') {
      const end = (side: 'from' | 'to') => (args[`${side}_ref`] !== undefined ? Number(args[`${side}_ref`]) : { x: Number(args[`${side}_x`]), y: Number(args[`${side}_y`]) })
      this.approvals.inputSent(page, scope?.spaceId)
      await dragBetween(page, end('from'), end('to'), assertActive)
    } else {
      const target = args.ref !== undefined ? Number(args.ref) : { x: Number(args.x), y: Number(args.y) }
      let approvedSecret = false
      const askSecret = () => {
        assertActive()
        return this.approvals.allow({ url: page.getURL(), method: 'GET', navigation: false, secretField: true }, client, scope?.spaceId)
      }
      if (name === 'type' && (await isSecretField(page, Number(args.ref)))) {
        if (!(await askSecret())) throw new Error('The user didn’t allow typing there.')
        approvedSecret = true
      }
      assertActive()
      this.approvals.inputSent(page, scope?.spaceId)
      if (name === 'type') this.approvals.typedInto(page, scope?.spaceId)
      if (name === 'click') await clickAt(page, target, assertActive)
      if (name === 'type') {
        const options: TypeOptions = {
          clear: args.clear === true,
          commit: args.commit === 'tab' || args.commit === 'enter' || args.commit === 'blur' ? args.commit : undefined,
          assertActive,
          confirmSecretFocus: async (moved) => {
            if (approvedSecret && !moved) return true
            if (!(await askSecret())) return false
            assertActive()
            approvedSecret = true
            return true
          }
        }
        await typeInto(page, Number(args.ref), String(args.text ?? ''), options)
      }
      if (name === 'press_key') await pressKey(page, String(args.key ?? ''), assertActive)
    }
    await sleep(SETTLE_MS)
    await loaded(page)
    this.still(id, false, page, live, scope)
    let noticeBlock = ''
    if (name === 'click' || name === 'type' || name === 'press_key') {
      const nodes = await accessibilityTree(page).catch((): AxNode[] => [])
      const secrets = await secretFieldRefs(page, nodes)
      this.still(id, false, page, live, scope)
      const notices = pageNotices(nodes, 6, secrets)
      if (notices.length) noticeBlock = `\nNotices on page:\n${notices.map((entry) => `- ${entry}`).join('\n')}`
    }
    return fromPages(`Done. The tab is at ${page.getURL()}, “${page.getTitle()}”. Read it again to see what changed.${noticeBlock}`)
  }

  private async openTab(url: string, spaceId: string | undefined, client: string, live: () => boolean, scope?: AgentSpaceScope): Promise<AgentContent[]> {
    if (!isWebUrl(url)) throw new Error('Only http and https URLs.')
    if (scope && spaceId && spaceId !== scope.spaceId) throw new Error('This AI chat session can only open tabs in its active space.')
    const wantedSpace = scope?.spaceId ?? spaceId
    const space = this.visibleSpaces(scope).find((candidate) => spaceAccess(candidate, scope) === 'act' && (!wantedSpace || candidate.id === wantedSpace))
    if (!space) throw new Error('No space you may act in. The user can allow it per space in YARC’s Settings → AI Apps.')
    const targetSpaceId = space.id
    const targetProfileId = space.profileId
    const spaceName = space.name
    const preApproved = await this.approvals.authorizeSingleNavigation({ url, method: 'GET', navigation: true }, client, scope?.spaceId)
    if (!preApproved) throw new Error('The user didn’t allow that.')
    if (!live() || !this.visibleSpaces(scope).some((candidate) => candidate.id === targetSpaceId && candidate.profileId === targetProfileId && spaceAccess(candidate, scope) === 'act'))
      throw new Error('That space no longer allows acting.')
    const item = this.browser.tabs.newTab('about:blank', { spaceId: targetSpaceId, activate: false })
    const sameSpace = () => {
      const target = this.allowed(item.id, true, scope)
      return !!target && target.space.id === targetSpaceId && target.space.profileId === targetProfileId
    }
    let page: WebContents
    try {
      page = await this.page(item.id, true, LOAD_WAIT_MS, scope)
      this.still(item.id, true, page, live, scope)
      if (!sameSpace()) throw gone(item.id, true)
      this.show(item.id, targetSpaceId)
      if (!(await this.approvals.guard(page, client, scope?.spaceId))) throw new Error(`YARC can’t watch the requests of tab ${item.id} it opened, so it won’t load ${url} in it.`)
      this.stillGuarded(item.id, page, live, scope)
      if (!sameSpace()) throw gone(item.id, true)
    } catch (err) {
      this.browser.tabs.close(item.id)
      throw err
    }
    const releaseNav = this.approvals.attachPreApprovedNavigation(page, url, 'GET', preApproved)
    this.approvals.inputSent(page, scope?.spaceId)
    const failed = await load(page, url, undefined, releaseNav)
    if (failed) throw new Error(`Opened tab ${item.id}, but ${url} didn’t load: ${failed}`)
    await sleep(SETTLE_MS)
    await loaded(page)
    this.still(item.id, false, page, live, scope)
    return fromPages(`Opened tab ${item.id} in ${spaceName}: ${page.getURL()}, “${page.getTitle()}”.`)
  }

  /** A tab or window the app's input opens comes here instead, held from its first request like open_tab's. */
  openedByApp(openerId: ID, opener: WebContents, url: string, postBody?: PostBody): boolean {
    const client = this.approvals.actingIn(opener)
    if (!client) return false
    void this.openHeld(openerId, opener, url, client, postBody).catch((err) => console.warn('[agent] could not open the tab a page asked for:', (err as Error).message))
    return true
  }

  private async openHeld(openerId: ID, opener: WebContents, url: string, client: string, postBody?: PostBody): Promise<void> {
    const panelSpaceId = this.approvals.panelSpaceFor(opener)
    const epoch = this.approvals.epochFor(panelSpaceId)
    const host = panelSpaceId ? this.panelHost() : undefined
    if (panelSpaceId && !host?.canActInSpace(panelSpaceId)) return
    const releaseOnce = panelSpaceId && host && host.effectiveSpaceAccess(panelSpaceId) !== 'act' ? host.holdOnceAct(panelSpaceId) : undefined
    try {
      const scopeForHeld: AgentSpaceScope | undefined = panelSpaceId
        ? { spaceId: panelSpaceId, access: () => (host?.effectiveSpaceAccess(panelSpaceId) && host.canActInSpace(panelSpaceId) ? 'act' : undefined) }
        : undefined
      const initialOpener = actableItem(this.browser.state, openerId, scopeForHeld)
      const profileId = initialOpener?.space.profileId
      if (!isWebUrl(url) || !profileId || !initialOpener) return
      // The page opens with the opener's own profile: a tab moved to another profile's space meanwhile would lend it other accounts.
      const stillAllowed = () => {
        const current = epoch === this.approvals.epochFor(panelSpaceId) ? actableItem(this.browser.state, openerId, scopeForHeld) : undefined
        return current?.space.profileId === profileId ? current : undefined
      }
      // A form's POST is asked about by the guard, once, as sending data, while still binding the original actors' epochs.
      const preApproved = postBody ? undefined : await this.approvals.authorizeNavigation(opener, { url, method: 'GET', navigation: true }, client, scopeForHeld?.spaceId, true)
      if (!postBody && !preApproved) return
      const postActors = postBody ? this.approvals.snapshotPageActors(opener, client, scopeForHeld?.spaceId) : undefined
      const allowedOpener = stillAllowed()
      if (!allowedOpener) return
      const item = this.browser.tabs.newTab('about:blank', { spaceId: allowedOpener.space.id, activate: false })
      const targetAllowed = (targetPage: WebContents) => {
        const target = stillAllowed() ? actableItem(this.browser.state, item.id, scopeForHeld) : undefined
        return !!target && target.space.id === allowedOpener.space.id && target.space.profileId === profileId && this.browser.live.get(item.id)?.wc === targetPage && !targetPage.isDestroyed()
      }
      const page = await this.page(item.id, true, LOAD_WAIT_MS, scopeForHeld).catch(() => undefined)
      if (page && targetAllowed(page)) this.show(item.id, allowedOpener.space.id)
      if (!page || !targetAllowed(page) || !(await this.approvals.guard(page, client, scopeForHeld?.spaceId)) || !targetAllowed(page) || !isGuarded(page)) return this.browser.tabs.close(item.id)
      this.approvals.inheritActors(opener, page)
      this.approvals.inputSent(page, scopeForHeld?.spaceId)
      const releaseNav = preApproved
        ? this.approvals.attachPreApprovedNavigation(page, url, 'GET', preApproved, true)
        : postActors
          ? this.approvals.attachPreApprovedNavigation(page, url, 'POST', postActors, false)
          : undefined
      const contentType = postBody && `Content-Type: ${postBody.contentType}${postBody.boundary ? `; boundary=${postBody.boundary}` : ''}`
      await load(page, url, postBody && { postData: postBody.data, extraHeaders: contentType }, releaseNav)
    } finally {
      releaseOnce?.()
    }
  }

  private async inspect(page: WebContents, target: number, levels: number): Promise<AgentContent[]> {
    const [state, selectors, chain] = await Promise.all([
      elementState(page, target).catch((): ElementState => ({})),
      selectorsFor(page, target).catch(() => []),
      elementChain(page, target, levels)
    ])
    const named = (node: InspectedNode) => `${node.tag}${node.id ? `#${node.id}` : ''}${node.classes ? `.${node.classes.trim().split(/\s+/).join('.')}` : ''}`
    const stateLines: string[] = []
    if (state.href) stateLines.push(`  href: ${state.href}`)
    if (state.value !== undefined) stateLines.push(`  value: ${JSON.stringify(state.value)}`)
    if (state.checked !== undefined) stateLines.push(`  checked: ${state.checked}`)
    if (state.disabled) stateLines.push('  disabled: true')
    if (state.placeholder) stateLines.push(`  placeholder: ${JSON.stringify(state.placeholder)}`)
    const lines = [
      ...(stateLines.length ? ['Element state:', ...stateLines, ''] : []),
      'Selectors for the element (elements on the page each matches):',
      ...(selectors.length ? selectors.map((candidate) => `  ${candidate.selector} (${candidate.count})`) : ['  none found']),
      '',
      'The element and its ancestors, innermost first:',
      ...chain.map((node, depth) => `  ${depth}. ${named(node)}  background: ${node.background || 'none'}  color: ${node.color}`)
    ]
    return fromPages(lines.join('\n'))
  }

  /** The user sees what the app does, and a page no window shows may not take input; the user's keyboard focus stays where it is. */
  private show(id: ID, spaceId?: ID): void {
    const tab = this.browser.live.get(id)
    if (!tab || this.browser.wins.some((window) => window.open && window.main.isShown(tab.view))) return
    if (spaceId) {
      const spaceWin = this.browser.wins.find((window) => window.open && (window === this.browser.cur ? this.browser.space.id : window.view.activeSpaceId) === spaceId)
      if (spaceWin) {
        this.browser.inWin(spaceWin, () => this.browser.activate(id, false))
        return
      }
    }
    this.browser.activate(id, false)
  }

  private async waitFor(id: ID, page: WebContents, wanted: string, role: string, until: number, live: () => boolean, scope?: AgentSpaceScope): Promise<AgentContent[]> {
    await loaded(page, Math.max(0, until - Date.now()))
    const wantedText = wanted.trim().toLowerCase()
    const wantedRole = role.trim().toLowerCase()
    while ((wantedText || wantedRole) && Date.now() < until) {
      this.still(id, false, page, live, scope)
      const remaining = Math.max(0, until - Date.now())
      const [nodes, secrets] = await Promise.race([
        accessibilityTree(page).then(async (ax): Promise<[AxNode[], Set<number>]> => [ax, await secretFieldRefs(page, ax)]),
        sleep(remaining).then((): [AxNode[], Set<number>] => [[], new Set()])
      ])
      const lines = axLines(nodes, secrets)
      const seen = wantedRole
        ? matchesRoleAndText(lines, wantedRole, wantedText)
        : lines.map((line) => `${line.name} ${line.value ?? ''} ${line.error ?? ''}`).join('\n').toLowerCase().includes(wantedText)
      if (seen && Date.now() <= until) {
        this.still(id, false, page, live, scope)
        if (wantedRole && wantedText) return text(`Found ${role} matching “${wanted}”.`)
        if (wantedRole) return text(`Found ${role}.`)
        return text(`Found “${wanted}”.`)
      }
      await sleep(Math.min(500, Math.max(0, until - Date.now())))
    }
    if (wantedRole && wantedText) return text(`${role} matching “${wanted}” didn’t appear within the time.`)
    if (wantedRole) return text(`No ${role} appeared within the time.`)
    return text(wantedText ? `“${wanted}” didn’t appear within the time.` : page.isLoading() ? 'Still loading.' : 'Loaded.')
  }

  /** Access is checked again after each wait: the user may have changed the space, stopped AI apps, or the tab may have closed. */
  private still(id: ID, acting: boolean, page: WebContents, live: () => boolean, scope?: AgentSpaceScope): void {
    if (!live()) throw new Error('The app stopped waiting for this call, or AI apps were turned off.')
    if (!this.allowed(id, acting, scope) || this.browser.live.get(id)?.wc !== page || page.isDestroyed()) throw gone(id, acting)
  }

  /** DevTools opened while the user was being asked takes the debugger, and with it the guard on the page's requests. */
  private stillGuarded(id: ID, page: WebContents, live: () => boolean, scope?: AgentSpaceScope): void {
    this.still(id, true, page, live, scope)
    if (!isGuarded(page)) throw new Error('YARC can’t watch this tab’s requests any more (its DevTools may be open), so it won’t act in it.')
  }

  /** Loads a sleeping tab; a page no window shows gets the window's size, so it lays out and takes clicks. */
  private async page(id: ID, acting: boolean, waitMs = LOAD_WAIT_MS, scope?: AgentSpaceScope): Promise<WebContents> {
    const allowed = this.allowed(id, acting, scope)
    if (!allowed) throw new Error(`No tab ${id} in a space you may ${acting ? 'act' : 'read'} in. Use list_tabs.`)
    const tab = this.browser.liveFor(allowed.item)
    if (!tab.view.getBounds().width) tab.view.setBounds(this.browser.cur.layout.content)
    this.touched.set(id, Date.now())
    this.browser.emitSoon()
    setTimeout(() => this.browser.emitSoon(), AGENT_TOUCH_MS + 100).unref()
    await loaded(tab.wc, Math.max(0, waitMs))
    if (!this.allowed(id, acting, scope) || tab.wc.isDestroyed()) throw gone(id, acting)
    return tab.wc
  }

  private allowed(id: ID, acting: boolean, scope?: AgentSpaceScope) {
    return (acting ? actableItem : readableItem)(this.browser.state, id, scope)
  }
}
