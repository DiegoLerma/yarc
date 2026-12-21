import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { AGENT_DEFAULT_PORT } from '../../shared/agent.ts'
import { AI_CHAT_WIDTH } from '../../shared/ai-chat-layout.ts'
import { FIRST_SPACE, SPACE_COLORS } from '../../shared/colors.ts'
import { writeFileAtomic, writeFileAtomicAsync } from './atomic-file.ts'
import type { FaviconCache } from './favicon-cache.ts'
import { perf, timed } from './perf.ts'
import { SIDE_PANEL_WIDTH } from '../../shared/side-panel-layout.ts'
import { upgradeSplit } from '../../shared/split.ts'
import type { PersistedState, Profile, Settings, Space } from '../../shared/types.ts'

export const newId = (): string => randomUUID()
export const MAX_ARCHIVE = 1000

export { SPACE_COLORS }

export const DEFAULT_SETTINGS: Settings = {
  sidebarVisible: true,
  sidebarWidth: 260,
  devtoolsWidth: 480,
  devtoolsHeight: 320,
  devtoolsBottom: false,
  sidePanelWidth: SIDE_PANEL_WIDTH.default,
  sidebarRight: false,
  addressInSidebar: false,
  titleBarLocked: false,
  archiveAfterHours: 12,
  searchEngine: 'google',
  littleArcForExternalLinks: true,
  linkRoutes: [],
  littleCloseAfterHours: 1,
  littleArcProfileId: '',
  peekPinnedLinks: true,
  adblock: true,
  adblockAllowlist: [],
  aiHints: true,
  aiHintsOff: [],
  aiHintsQuiet: [],
  autoUpdate: true,
  floatVideos: true,
  shortcuts: {},
  theme: 'system',
  appIcon: 'classic',
  reduceMotion: false,
  syncHistory: false,
  syncSpaces: true,
  syncReminderHidden: false,
  agentControl: false,
  agentPort: AGENT_DEFAULT_PORT,
  aiChatVisible: false,
  aiChatWidth: AI_CHAT_WIDTH.default,
  startSurfaceHidden: false,
  seaFollowsSun: false
}

export function defaultState(): PersistedState {
  const profile: Profile = { id: newId(), name: 'Default', favorites: [] }
  const space: Space = {
    id: newId(),
    ...FIRST_SPACE,
    profileId: profile.id,
    pinned: [],
    today: [],
    splits: []
  }
  return {
    version: 1,
    profiles: [profile],
    spaces: [space],
    activeSpaceId: space.id,
    settings: { ...DEFAULT_SETTINGS },
    archive: [],
    littleArc: { profileByHost: {} },
    windows: []
  }
}

export function normalize(raw: Partial<PersistedState>): PersistedState {
  const base = defaultState()
  const profiles = raw.profiles?.length ? raw.profiles : base.profiles
  const spaces = (raw.spaces?.length ? raw.spaces : base.spaces).map((s) => ({
    ...s,
    pinned: s.pinned ?? [],
    today: s.today ?? [],
    splits: (s.splits ?? []).flatMap((sp) => upgradeSplit(sp) ?? []),
    profileId: profiles.some((p) => p.id === s.profileId) ? s.profileId : profiles[0].id
  }))
  const spaceProfile = new Map(spaces.map((s) => [s.id, s.profileId]))
  const archive =
    profiles.length > 1
      ? (raw.archive ?? []).map((entry) => {
          if (entry.profileId) return entry
          const inferred = spaceProfile.get(entry.spaceId)
          return inferred ? { ...entry, profileId: inferred } : entry
        })
      : (raw.archive ?? [])
  return {
    version: 1,
    profiles: profiles.map((p) => ({ ...p, favorites: p.favorites ?? [] })),
    spaces,
    activeSpaceId: spaces.some((s) => s.id === raw.activeSpaceId) ? raw.activeSpaceId! : spaces[0].id,
    settings: { ...DEFAULT_SETTINGS, ...raw.settings },
    archive,
    littleArc: { size: raw.littleArc?.size, profileByHost: raw.littleArc?.profileByHost ?? {} },
    lastSeenVersion: raw.lastSeenVersion,
    seenSpotlights: Array.isArray(raw.seenSpotlights) ? raw.seenSpotlights.filter((id) => typeof id === 'string') : undefined,
    getStartedUsed: Array.isArray(raw.getStartedUsed) ? raw.getStartedUsed.filter((id) => typeof id === 'string') : undefined,
    whatsNewSeenVersion: raw.whatsNewSeenVersion,
    waitingUpdate: raw.waitingUpdate,
    windows: (raw.windows ?? []).filter((w) => w && typeof w.id === 'string').map((w) => ({ ...w, selected: w.selected ?? {}, splits: w.splits ?? {} }))
  }
}

export function incognitoState(settings: Settings): PersistedState {
  const state = defaultState()
  state.profiles[0].name = 'Incognito'
  Object.assign(state.spaces[0], { name: 'Incognito', emoji: '🥷', color: '#161616', appearance: 'dark', background: undefined })
  state.settings = structuredClone(settings)
  return state
}

export class Store {
  state: PersistedState
  readonly firstRun: boolean
  private readonly file: string | undefined
  private readonly favicons: FaviconCache | undefined
  private timer: NodeJS.Timeout | undefined
  private writeSequence = 0
  beforeWrite: (() => void) | undefined

  /** Without a file (incognito), it lives in memory only. */
  constructor(file: string | undefined, initial?: PersistedState, favicons?: FaviconCache) {
    this.file = file
    this.favicons = favicons
    this.firstRun = !!file && !existsSync(file)
    this.state = initial ?? this.load()
    if (this.file && this.favicons?.externalizeState(this.state)) this.save()
  }

  private load(): PersistedState {
    if (!this.file) return defaultState()
    pruneAbandonedTemps(this.file)
    try {
      if (existsSync(this.file)) return normalize(JSON.parse(readFileSync(this.file, 'utf8')))
    } catch (err) {
      console.error('[store] could not read state, keeping a backup and starting fresh', err)
      try {
        renameSync(this.file, `${this.file}.corrupt-${Date.now()}`)
        pruneBackups(this.file)
      } catch {}
    }
    return defaultState()
  }

  save(): void {
    this.timer ??= setTimeout(() => void this.flushAsync(), 2000)
  }

  private serializeForWrite(): string {
    this.beforeWrite?.()
    const json = JSON.stringify(this.state)
    perf?.add('state.json bytes', Buffer.byteLength(json))
    return json
  }

  /** Synchronous: runs at quit. */
  flush(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.writeSequence++
    if (!this.file) return
    const file = this.file
    timed('save state', () => {
      const json = this.serializeForWrite()
      mkdirSync(dirname(file), { recursive: true })
      writeFileAtomic(file, json)
    })
  }

  async flushAsync(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.file) return
    const file = this.file
    const sequence = ++this.writeSequence
    const json = timed('save state', () => this.serializeForWrite())
    try {
      await writeFileAtomicAsync(file, json)
    } catch (err) {
      console.error('[store] could not save state', err)
      if (sequence === this.writeSequence) this.save()
    }
  }

  replace(next: PersistedState): void {
    this.state = normalize(next)
    this.favicons?.externalizeState(this.state)
    this.save()
  }

  get activeSpace(): Space {
    return this.state.spaces.find((s) => s.id === this.state.activeSpaceId) ?? this.state.spaces[0]
  }

  space(id: string): Space | undefined {
    return this.state.spaces.find((s) => s.id === id)
  }

  profile(id: string): Profile | undefined {
    return this.state.profiles.find((p) => p.id === id)
  }
}

/** Each holds every tab's URL. */
function pruneBackups(file: string): void {
  const dir = dirname(file)
  const prefix = `${basename(file)}.corrupt-`
  const backups = readdirSync(dir)
    .filter((name) => name.startsWith(prefix))
    .sort((a, b) => Number(b.slice(prefix.length)) - Number(a.slice(prefix.length)))
  for (const old of backups.slice(3)) rmSync(join(dir, old), { force: true })
}

/** An abrupt exit during an async save leaves `state.json.<pid>.<n>.tmp` behind. */
function pruneAbandonedTemps(file: string): void {
  const dir = dirname(file)
  if (!existsSync(dir)) return
  const prefix = `${basename(file)}.`
  try {
    for (const name of readdirSync(dir)) {
      if (name.startsWith(prefix) && name.endsWith('.tmp')) rmSync(join(dir, name), { force: true })
    }
  } catch (err) {
    console.warn('[store] could not remove old temp file', err)
  }
}
