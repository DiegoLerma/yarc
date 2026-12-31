import type { LoadURLOptions, PostBody, WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { actableItem, AGENT_KEYS, type AgentScope, type AxNode, AGENT_TOUCH_MS, agentSpaces, agentTabs, axLines, axNoticeSecretCandidates, axSecretCandidates, axWaitSecretCandidates, findInPage, historyReadable, isWebUrl, matchesRoleAndText, rowLimit, pageNotices, pageText, pageTree, readableItem, spaceAccessFor, untrusted } from '../../shared/agent'
import type { ID } from '../../shared/types'
import { clickAt, dragBetween, pressKey, scrollBy, secretFieldUrl, typeInto } from '../core/page-control'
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
  {
    name: 'read_page',
    description: "A tab's page as a compact accessibility tree (controls include ref, value, and states like checked/selected/disabled/invalid), or its visible text. What the page embeds from elsewhere comes under a `frame` line, with refs like any other.",
    inputSchema: objectSchema(
      {
        ...tabId,
        mode: { type: 'string', enum: ['tree', 'text'] },
        max_chars: { type: 'number', description: 'Default 40000 for text, 20000 for tree.' },
        offset: { type: 'number', description: 'Character offset when output was truncated. Default 0.' }
      },
      ['tab_id']
    )
  },
  {
    name: 'inspect',
    description:
      'Live element state (href, non-secret value, checked), selectors for the element at a ref (with how many elements on the page each matches), and the element and its ancestors with their tag, id, classes, background and colour, innermost first. A colour that won’t change is often painted by an ancestor.',
    inputSchema: objectSchema({ ...tabId, ...ref, levels: { type: 'number', description: 'Ancestors to include, default 6.' } }, ['tab_id', 'ref'])
  },
  { name: 'find', description: 'Elements whose role, text, value, or link URL contains every word of the query (links include URL).', inputSchema: objectSchema({ ...tabId, query: { type: 'string' } }, ['tab_id', 'query']) },
  { name: 'screenshot', description: "A PNG of what the tab's page shows, one pixel per CSS pixel. Only for a tab on screen in a YARC window.", inputSchema: objectSchema(tabId, ['tab_id']) },
  { name: 'search_history', description: 'Pages visited before, from the profiles whose every space you may read. Matches title or URL.', inputSchema: objectSchema({ query: { type: 'string' }, limit: { type: 'number', description: 'Default 30.' } }, ['query']) },
  {
    name: 'open_tab',
    description: 'Opens an http(s) URL as a new Today tab in a space you may act in and shows it. Going to a new site after you read something can wait for the user’s yes.',
    inputSchema: objectSchema({ url: { type: 'string' }, space_id: { type: 'string', description: 'Default: the first space you may act in.' } }, ['url'])
  },
  {
    name: 'navigate',
    description: 'Loads an http(s) URL in a tab, or goes back, forward or reloads.',
    inputSchema: objectSchema({ ...tabId, url: { type: 'string' }, go: { type: 'string', enum: ['back', 'forward', 'reload'] } }, ['tab_id'])
  },
  { name: 'click', description: 'Clicks an element by ref, or a point in screenshot pixels.', inputSchema: objectSchema({ ...tabId, ...ref, x: { type: 'number' }, y: { type: 'number' } }, ['tab_id']) },
  {
    name: 'drag',
    description: 'Drags with the mouse held down from an element (from_ref) or a point (from_x, from_y) to an element (to_ref) or a point (to_x, to_y), in screenshot pixels: a slider, a sortable list, a line between two dots, drag and drop.',
    inputSchema: objectSchema(
      { ...tabId, from_ref: ref.ref, from_x: { type: 'number' }, from_y: { type: 'number' }, to_ref: ref.ref, to_x: { type: 'number' }, to_y: { type: 'number' } },
      ['tab_id']
    )
  },
  { name: 'type', description: 'Types text into the field with this ref. A password, card, or secret-named field waits for the user’s yes.', inputSchema: objectSchema({ ...tabId, ...ref, text: { type: 'string' } }, ['tab_id', 'ref', 'text']) },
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
const BUSY_TAB = 'Another AI session is using this tab.'

const text = (value: string): AgentContent[] => [{ type: 'text', text: value }]
const fromPages = (value: string): AgentContent[] => text(untrusted(value, randomUUID()))
const gone = (id: ID, acting: boolean) => new Error(`No tab ${id} in a space you may ${acting ? 'act' : 'read'} in any more. Use list_tabs.`)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const EMPTY_SECRETS: ReadonlySet<number> = new Set()

async function verifyCandidates(page: WebContents, nodes: AxNode[], allCandidates: number[], toCheck: number[]): Promise<Set<number>> {
  const secrets = new Set(allCandidates)
  if (!toCheck.length) return secrets
  const foundSecrets = await secretFieldRefs(page, nodes, toCheck)
  for (const candidate of toCheck) {
    if (!foundSecrets.has(candidate)) secrets.delete(candidate)
  }
  return secrets
}

function matchesWait(nodes: AxNode[], secrets: ReadonlySet<number>, wantedRole: string, wantedText: string): boolean {
  const lines = axLines(nodes, secrets)
  if (wantedRole) return matchesRoleAndText(lines, wantedRole, wantedText)
  return lines.map((line) => `${line.name} ${line.value ?? ''} ${line.error ?? ''}`).join('\n').toLowerCase().includes(wantedText)
}

/** The load's error, if it failed; another navigation taking over (a redirect by script) isn't a failure. */
async function load(page: WebContents, url: string, options?: LoadURLOptions): Promise<string | undefined> {
  const aborted = -3
  const outcome = page.loadURL(url, options).then(
    () => undefined,
    (err: { errno?: number; message?: string }) => (err.errno === aborted ? undefined : String(err.message ?? err))
  )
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

export interface AgentCaller {
  client: string
  approvals: AgentApprovals
  scope: AgentScope
}

export class AgentTools {
  private readonly browser: Browser
  private readonly touched = new Map<ID, number>()
  private readonly bends: AgentBends
  private readonly organise: AgentOrganise

  constructor(browser: Browser) {
    this.browser = browser
    this.bends = new AgentBends(browser)
    this.organise = new AgentOrganise(browser)
  }

  actedOn(id: ID): boolean {
    return Date.now() - (this.touched.get(id) ?? 0) < AGENT_TOUCH_MS
  }

  /** `live`: the call's app still waits and its session is still active; checked again after every wait, before anything happens in a page. */
  async run(name: string, args: Record<string, unknown>, caller: AgentCaller, live: () => boolean = () => true): Promise<AgentContent[]> {
    const has = (tools: AgentTool[]) => tools.some((tool) => tool.name === name)
    const result = has(BEND_TOOLS)
      ? this.bends.run(name, args, caller.scope)
      : has(ORGANISE_TOOLS)
        ? this.organise.run(name, args, caller.scope, (page) => caller.approvals.isBusyElsewhere(page))
        : ACTS.includes(name)
          ? await this.act(name, args, caller, live)
          : await this.read(name, args, caller, live)
    if (name !== 'list_spaces') caller.approvals.read()
    return result
  }

  private async read(name: string, args: Record<string, unknown>, caller: AgentCaller, live: () => boolean): Promise<AgentContent[]> {
    const state = this.browser.state
    if (name === 'list_spaces') {
      const spaces = agentSpaces(state, caller.scope).map((space) => ({ id: space.id, name: space.name, profile: state.profiles.find((profile) => profile.id === space.profileId)?.name, access: spaceAccessFor(space, caller.scope), active: space.id === state.activeSpaceId }))
      const noneMessage =
        caller.scope.kind === 'space'
          ? 'This space is not shared with AI yet. Allow Read or Act for this space in YARC.'
          : 'The user hasn’t let you into any space. They can allow it per space in YARC’s Settings → AI Apps.'
      return text(spaces.length ? JSON.stringify(spaces, null, 1) : noneMessage)
    }
    if (name === 'list_tabs') {
      const spaces = agentSpaces(state, caller.scope).filter((space) => !args.space_id || space.id === args.space_id)
      const isLive = (id: ID) => this.browser.live.get(id)?.destroyed === false
      const rows = spaces.map((space) => ({ space: { id: space.id, name: space.name, access: spaceAccessFor(space, caller.scope) }, tabs: agentTabs(state, space).map((tab) => ({ ...tab, loaded: isLive(tab.id), selected: space.activeItemId === tab.id })) }))
      return fromPages(JSON.stringify(rows, null, 1))
    }
    if (name === 'search_history') {
      const limit = rowLimit(args.limit)
      const profiles = state.profiles.filter((profile) => historyReadable(state, profile.id, caller.scope))
      if (!profiles.length) return text('History is only offered for a profile whose every space you may read, and there is none.')
      const rows = profiles.flatMap((profile) => this.browser.profiles.history(profile.id).search(String(args.query ?? ''), limit).map((entry) => ({ url: entry.url, title: entry.title, visits: entry.visitCount, last: new Date(entry.lastVisit).toISOString() })))
      return fromPages(JSON.stringify(rows.slice(0, limit), null, 1))
    }
    const id = String(args.tab_id ?? '')
    const until = Date.now() + Math.min(Number(args.timeout_ms) || 10_000, WAIT_FOR_MAX_MS)
    const page = await this.page(id, false, name === 'wait_for' ? until - Date.now() : LOAD_WAIT_MS, caller.scope)
    this.still(id, false, page, live, caller.scope)
    // Each read is checked again once it's done: sharing may have stopped while the page was being read.
    const checked = <T>(result: T): T => {
      this.still(id, false, page, live, caller.scope)
      return result
    }
    if (name === 'screenshot') {
      if (!this.browser.wins.some((window) => window.open && window.main.isShown(this.browser.live.get(id)!.view)))
        throw new Error('A screenshot needs the tab on screen in a YARC window (this one is in the background). Use read_page (includes field values and states) or select_tab first.')
      return checked([{ type: 'image', data: (await viewportShot(page)).toString('base64'), mimeType: 'image/png' }])
    }
    if (name === 'wait_for') return this.waitFor(id, page, String(args.text ?? ''), String(args.role ?? ''), until, live, caller.scope)
    if (name === 'inspect') return checked(await this.inspect(page, Number(args.ref), Math.min(Math.max(Number(args.levels) || 6, 1), 20)))
    const nodes = checked(await accessibilityTree(page))
    const secrets = checked(await secretFieldRefs(page, nodes))
    if (name === 'find') return fromPages(findInPage(nodes, String(args.query ?? ''), secrets))
    const defaultMax = args.mode === 'text' ? 40_000 : 20_000
    const maxChars = Math.max(Number(args.max_chars) || defaultMax, 500)
    const offset = Math.max(0, Math.floor(Number(args.offset) || 0))
    const body = args.mode === 'text' ? pageText(nodes, maxChars, secrets, offset) : pageTree(nodes, maxChars, secrets, offset)
    return fromPages(`${page.getURL()}\n${page.getTitle()}\n\n${body}`)
  }

  private async act(name: string, args: Record<string, unknown>, caller: AgentCaller, live: () => boolean): Promise<AgentContent[]> {
    if (name === 'open_tab') return this.openTab(String(args.url ?? ''), args.space_id ? String(args.space_id) : undefined, caller, live)
    const id = String(args.tab_id ?? '')
    const page = await this.page(id, true, LOAD_WAIT_MS, caller.scope)
    this.still(id, true, page, live, caller.scope)
    if (caller.approvals.isBusyElsewhere(page)) throw new Error(BUSY_TAB)
    this.show(id)
    if (!(await caller.approvals.guard(page, caller.client))) {
      if (caller.approvals.isBusyElsewhere(page)) throw new Error(BUSY_TAB)
      throw new Error('YARC can’t watch this tab’s requests (its DevTools may be open), so it won’t act in it.')
    }
    this.still(id, true, page, live, caller.scope)
    if (name === 'navigate') {
      const url = String(args.url ?? '')
      if (url) {
        if (!isWebUrl(url)) throw new Error('Only http and https URLs.')
        if (!(await caller.approvals.allow({ url, method: 'GET', navigation: true }, caller.client))) throw new Error('The user didn’t allow that.')
        this.stillGuarded(id, page, live, caller)
        caller.approvals.inputSent(page)
        this.browser.live.get(id)!.hasClickNobodyMade = true
        const failed = await load(page, url)
        if (failed) throw new Error(`${url} didn’t load: ${failed}`)
      } else {
        caller.approvals.inputSent(page)
        if (args.go === 'back') page.navigationHistory.goBack()
        else if (args.go === 'forward') page.navigationHistory.goForward()
        else page.reload()
      }
    } else if (name === 'scroll') await scrollBy(page, args.direction === 'up' ? -600 : 600)
    else if (name === 'drag') {
      const end = (side: 'from' | 'to') => (args[`${side}_ref`] !== undefined ? Number(args[`${side}_ref`]) : { x: Number(args[`${side}_x`]), y: Number(args[`${side}_y`]) })
      this.stillGuarded(id, page, live, caller)
      caller.approvals.inputSent(page)
      await dragBetween(page, end('from'), end('to'))
    } else {
      const target = args.ref !== undefined ? Number(args.ref) : { x: Number(args.x), y: Number(args.y) }
      const secretIn = name === 'type' ? await secretFieldUrl(page, Number(args.ref)) : undefined
      if (secretIn !== undefined && !(await caller.approvals.allow({ url: secretIn, method: 'GET', navigation: false, secretField: true }, caller.client)))
        throw new Error('The user didn’t allow typing there.')
      this.stillGuarded(id, page, live, caller)
      caller.approvals.inputSent(page)
      if (name === 'type') caller.approvals.typedInto(page)
      if (name === 'click') await clickAt(page, target)
      if (name === 'type') await typeInto(page, Number(args.ref), String(args.text ?? ''))
      if (name === 'press_key') await pressKey(page, String(args.key ?? ''))
    }
    await sleep(SETTLE_MS)
    await loaded(page)
    this.still(id, false, page, live, caller.scope)
    let noticeBlock = ''
    if (name === 'click' || name === 'type' || name === 'press_key') {
      const nodes = await accessibilityTree(page).catch((): AxNode[] => [])
      const allCandidates = axSecretCandidates(nodes)
      const noticeCandidates = axNoticeSecretCandidates(nodes, allCandidates)
      const secrets = await verifyCandidates(page, nodes, allCandidates, noticeCandidates)
      this.still(id, false, page, live, caller.scope)
      const notices = pageNotices(nodes, secrets)
      if (notices.length) noticeBlock = `\nNotices on page:\n${notices.map((entry) => `- ${entry}`).join('\n')}`
    }
    return fromPages(`Done. The tab is at ${page.getURL()}, “${page.getTitle()}”. Read it again to see what changed.${noticeBlock}`)
  }

  private async openTab(url: string, spaceId: string | undefined, caller: AgentCaller, live: () => boolean): Promise<AgentContent[]> {
    if (!isWebUrl(url)) throw new Error('Only http and https URLs.')
    if (caller.scope.kind === 'space' && spaceId && spaceId !== caller.scope.spaceId) throw new Error('This session can only open tabs in its own space.')
    const wantedSpaceId = caller.scope.kind === 'space' ? caller.scope.spaceId : spaceId
    const space = agentSpaces(this.browser.state, caller.scope).find((candidate) => spaceAccessFor(candidate, caller.scope) === 'act' && (!wantedSpaceId || candidate.id === wantedSpaceId))
    if (!space) {
      throw new Error(
        caller.scope.kind === 'space'
          ? 'This space does not allow acting. Allow Act for this space in YARC.'
          : 'No space you may act in. The user can allow it per space in YARC’s Settings → AI Apps.'
      )
    }
    if (!(await caller.approvals.allow({ url, method: 'GET', navigation: true }, caller.client))) throw new Error('The user didn’t allow that.')
    if (!live() || !agentSpaces(this.browser.state, caller.scope).some((candidate) => candidate.id === space.id && spaceAccessFor(candidate, caller.scope) === 'act'))
      throw new Error('That space no longer allows acting.')
    const item = this.browser.tabs.newTab('about:blank', { spaceId: space.id, activate: false })
    const page = await this.page(item.id, true, LOAD_WAIT_MS, caller.scope)
    this.still(item.id, true, page, live, caller.scope)
    this.show(item.id)
    if (!(await caller.approvals.guard(page, caller.client))) throw new Error(`YARC can’t watch the requests of tab ${item.id} it opened, so it won’t load ${url} in it.`)
    this.still(item.id, true, page, live, caller.scope)
    caller.approvals.inputSent(page)
    const failed = await load(page, url)
    if (failed) throw new Error(`Opened tab ${item.id}, but ${url} didn’t load: ${failed}`)
    await sleep(SETTLE_MS)
    await loaded(page)
    this.still(item.id, false, page, live, caller.scope)
    return fromPages(`Opened tab ${item.id} in ${space.name}: ${page.getURL()}, “${page.getTitle()}”.`)
  }

  /** A tab or window the app's input opens comes here instead, held from its first request like open_tab's. */
  openedByApp(openerId: ID, url: string, owner: AgentCaller, postBody?: PostBody): boolean {
    void this.openHeld(openerId, url, owner, postBody).catch((err) => console.warn('[agent] could not open the tab a page asked for:', (err as Error).message))
    return true
  }

  private async openHeld(openerId: ID, url: string, owner: AgentCaller, postBody?: PostBody): Promise<void> {
    const epoch = owner.approvals.epoch
    const profileId = actableItem(this.browser.state, openerId, owner.scope)?.space.profileId
    if (!isWebUrl(url) || !profileId) return
    // The page opens with the opener's own profile: a tab moved to another profile's space meanwhile would lend it other accounts.
    const stillAllowed = () => {
      const opener = epoch === owner.approvals.epoch ? actableItem(this.browser.state, openerId, owner.scope) : undefined
      return opener?.space.profileId === profileId ? opener : undefined
    }
    // A form's POST is asked about by the guard, once, as sending data.
    if (!postBody && !(await owner.approvals.allow({ url, method: 'GET', navigation: true }, owner.client))) return
    const opener = stillAllowed()
    if (!opener) return
    const item = this.browser.tabs.newTab('about:blank', { spaceId: opener.space.id, activate: false })
    const page = await this.page(item.id, true, LOAD_WAIT_MS, owner.scope).catch(() => undefined)
    const childAllowed = (target: WebContents) =>
      !!stillAllowed() && !!actableItem(this.browser.state, item.id, owner.scope) && this.browser.live.get(item.id)?.wc === target && !target.isDestroyed()
    if (page && childAllowed(page)) this.show(item.id)
    if (!page || !childAllowed(page) || !(await owner.approvals.guard(page, owner.client)) || !childAllowed(page)) {
      if (opener.space.today.some((tab) => tab.id === item.id)) this.browser.tabs.close(item.id)
      return
    }
    owner.approvals.inputSent(page)
    if (postBody) this.browser.live.get(item.id)!.sentFormTo = url
    const contentType = postBody && `Content-Type: ${postBody.contentType}${postBody.boundary ? `; boundary=${postBody.boundary}` : ''}`
    await load(page, url, postBody && { postData: postBody.data, extraHeaders: contentType })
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
    const selectorLines = state.framed
      ? ['  none: the element is in a frame inside the page, and a Bend changes only the page itself']
      : selectors.map((candidate) => `  ${candidate.selector} (${candidate.count})`)
    const lines = [
      ...(stateLines.length ? ['Element state:', ...stateLines, ''] : []),
      'Selectors for the element (elements on the page each matches):',
      ...(selectorLines.length ? selectorLines : ['  none found']),
      '',
      'The element and its ancestors, innermost first:',
      ...chain.map((node, depth) => `  ${depth}. ${named(node)}  background: ${node.background || 'none'}  color: ${node.color}`)
    ]
    return fromPages(lines.join('\n'))
  }

  /** The user sees what the app does, and a page no window shows may not take input; the user's keyboard focus stays where it is. */
  private show(id: ID): void {
    const tab = this.browser.live.get(id)
    if (tab && !this.browser.wins.some((window) => window.open && window.main.isShown(tab.view))) this.browser.activate(id, false)
  }

  private async waitFor(id: ID, page: WebContents, wanted: string, role: string, until: number, live: () => boolean, scope: AgentScope): Promise<AgentContent[]> {
    await loaded(page, Math.max(0, until - Date.now()))
    const wantedText = wanted.trim().toLowerCase()
    const wantedRole = role.trim().toLowerCase()
    while ((wantedText || wantedRole) && Date.now() < until) {
      this.still(id, false, page, live, scope)
      const remaining = Math.max(0, until - Date.now())
      const seen = await Promise.race([
        accessibilityTree(page).then(async (nodes): Promise<boolean> => {
          const allCandidates = axSecretCandidates(nodes)
          // Match with every candidate redacted first so polling costs zero DevTools describe calls unless the match depends on a field value or option.
          if (matchesWait(nodes, new Set(allCandidates), wantedRole, wantedText)) return true
          if (!matchesWait(nodes, EMPTY_SECRETS, wantedRole, wantedText)) return false
          const toCheck = axWaitSecretCandidates(nodes, allCandidates, wantedRole, wantedText)
          const secrets = await verifyCandidates(page, nodes, allCandidates, toCheck)
          return matchesWait(nodes, secrets, wantedRole, wantedText)
        }),
        sleep(remaining).then(() => false)
      ])
      if (seen && Date.now() <= until) {
        this.still(id, false, page, live, scope)
        if (wantedRole && wantedText) return text(`Found ${role} matching “${wanted}”.`)
        if (wantedRole) return text(`Found ${role}.`)
        return text(`Found “${wanted}”.`)
      }
      await sleep(Math.min(500, Math.max(0, until - Date.now())))
    }
    this.still(id, false, page, live, scope)
    if (wantedRole && wantedText) return text(`${role} matching “${wanted}” didn’t appear within the time.`)
    if (wantedRole) return text(`No ${role} appeared within the time.`)
    return text(wantedText ? `“${wanted}” didn’t appear within the time.` : page.isLoading() ? 'Still loading.' : 'Loaded.')
  }

  /** Access is checked again after each wait: the user may have changed the space, stopped AI apps, or the tab may have closed. */
  private still(id: ID, acting: boolean, page: WebContents, live: () => boolean, scope: AgentScope): void {
    if (!live()) throw new Error('The app stopped waiting for this call, or AI apps were turned off.')
    if (!this.allowed(id, acting, scope) || this.browser.live.get(id)?.wc !== page || page.isDestroyed()) throw gone(id, acting)
  }

  /** DevTools opened while the user was being asked takes the debugger, and with it the guard on the page's requests. */
  private stillGuarded(id: ID, page: WebContents, live: () => boolean, caller: AgentCaller): void {
    this.still(id, true, page, live, caller.scope)
    if (!caller.approvals.owns(page)) throw new Error('YARC can’t watch this tab’s requests any more (its DevTools may be open), so it won’t act in it.')
  }

  /** Loads a sleeping tab. */
  private async page(id: ID, acting: boolean, waitMs: number, scope: AgentScope): Promise<WebContents> {
    const allowed = this.allowed(id, acting, scope)
    const refusal = `No tab ${id} in a space you may ${acting ? 'act' : 'read'} in. Use list_tabs.`
    if (!allowed) throw new Error(refusal)
    const tab = this.browser.liveInBackground(allowed.item)
    this.touched.set(id, Date.now())
    this.browser.emitSoon()
    setTimeout(() => this.browser.emitSoon(), AGENT_TOUCH_MS + 100).unref()
    await loaded(tab.wc, Math.max(0, waitMs))
    if (!this.allowed(id, acting, scope) || tab.wc.isDestroyed()) throw gone(id, acting)
    return tab.wc
  }

  private allowed(id: ID, acting: boolean, scope: AgentScope) {
    return (acting ? actableItem : readableItem)(this.browser.state, id, scope)
  }
}
