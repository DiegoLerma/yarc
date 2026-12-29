import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import logo from '../../../../build/icon.svg'
import { APP_ICON_MODES, dayIcon, DYNAMIC_ICON_SLOTS, formatSlotTime, msUntilNextSlot, slotForDate } from '../../../shared/day-cycle'
import { cleanMatch } from '../../../shared/link-routes'
import { permissionLabel, siteName, type SitePermissionRow } from '../../../shared/permissions'
import { themeChoices } from '../../../shared/settings'
import { findSettings, isOffered, SETTINGS, SETTINGS_SECTIONS, type FoundSetting } from '../../../shared/settings-list'
import { SIDEBAR_WIDTH, type AppState, type OverlayMode, type Profile, type SearchEngine, type SettingsSection as Section } from '../../../shared/types'
import { SEARCH_ENGINES } from '../../../shared/url'
import { activeSpace, cx, dispatch, isShortcut } from '../api'
import { Icon } from '../icons'
import { Dialog } from './Dialog'
import { Group, HoursSelect, patch, Row, rowText, Select, ToggleRow, type HoursOption } from './settings-controls'
import { AgentSettings } from './AgentSettings'
import { Choice } from './Choice'
import { ExtensionSettings } from './ExtensionSettings'
import { SettingsFound, SettingsSearchField } from './SettingsSearch'
import { ShortcutSettings } from './ShortcutSettings'
import { SyncSettings } from './SyncSettings'
import './panels.css'
import './settings.css'

const FOUND_MARK_MS = 1600

const ARCHIVE_OPTIONS: HoursOption[] = [
  { hours: 0, label: 'Never' },
  { hours: 12, label: 'After 12 hours' },
  { hours: 24, label: 'After 24 hours' },
  { hours: 168, label: 'After 7 days' },
  { hours: 720, label: 'After 30 days' }
]

const LITTLE_CLOSE_OPTIONS: HoursOption[] = [
  { hours: 1, label: 'After 1 hour' },
  { hours: 6, label: 'After 6 hours' },
  { hours: 12, label: 'After 12 hours' },
  { hours: 0, label: 'Never' }
]

function useLiveIconSlot(enabled: boolean): number {
  const [slot, setSlot] = useState(() => slotForDate())
  useEffect(() => {
    if (!enabled) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = () => {
      clearTimeout(timer)
      const now = new Date()
      setSlot(slotForDate(now))
      timer = setTimeout(tick, msUntilNextSlot(now))
    }
    tick()
    window.addEventListener('focus', tick)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', tick)
    }
  }, [enabled])
  return slot
}

function useFindKey(onFind: () => void): void {
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!isShortcut(event, 'find')) return
      event.preventDefault()
      onFind()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}

function useBringToRow(shown: FoundSetting | undefined): void {
  useEffect(() => {
    if (!shown) return
    const row = shown.setting && document.querySelector<HTMLElement>(`[data-setting="${shown.setting}"]`)
    if (!row) return document.getElementById(`set-tab-${shown.section}`)?.focus()
    row.tabIndex = -1
    row.focus({ preventScroll: true })
    row.scrollIntoView({ block: 'center' })
    row.classList.add('found')
    const unmark = () => row.classList.remove('found')
    const timer = setTimeout(unmark, FOUND_MARK_MS)
    return () => {
      clearTimeout(timer)
      unmark()
    }
  }, [shown])
}

const sectionIn = ({ section }: { section?: Section }): Section => (SETTINGS_SECTIONS.some((entry) => entry.id === section) ? section! : 'general')

export function Settings({ state, mode, close }: { state: AppState; mode: Extract<OverlayMode, { kind: 'settings' }>; close: () => void }) {
  const [section, setSection] = useState<Section>(sectionIn(mode))
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  const [shown, setShown] = useState<FoundSetting>()
  const searchField = useRef<HTMLInputElement>(null)
  const liveSlot = useLiveIconSlot(state.settings.appIcon === 'dynamic')
  const activeLogo = state.settings.appIcon === 'dynamic' ? dayIcon(liveSlot) : logo
  const found = findSettings(query, state)
  const openSection = query ? undefined : section
  const sectionInReach = found[selected]?.section ?? section

  useEffect(() => {
    if (mode.searching) return
    setQuery('')
    if (mode.section) setSection(sectionIn(mode))
    if (mode.setting) setShown({ ...SETTINGS[mode.setting], setting: mode.setting })
  }, [mode])
  useEffect(() => {
    document.getElementById(`set-tab-${sectionInReach}`)?.scrollIntoView({ block: 'nearest' })
  }, [sectionInReach])
  useFindKey(() => searchField.current?.select())
  useBringToRow(shown)

  const tellMain = (now: { section: Section; searching?: boolean }) => dispatch({ type: 'overlay', mode: { kind: 'settings', ...now } })
  const open = (next: Section) => {
    setSection(next)
    setQuery('')
    tellMain({ section: next })
  }
  const openFound = (entry: FoundSetting) => {
    open(entry.section)
    setShown(entry)
  }
  const search = (typed: string) => {
    const next = typed.trimStart()
    setQuery(next)
    setSelected(0)
    if (!next !== !query) tellMain({ section, searching: next !== '' })
  }
  const onNavKey = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const currentIndex = SETTINGS_SECTIONS.findIndex((entry) => entry.id === section)
    const next = SETTINGS_SECTIONS[(currentIndex + (event.key === 'ArrowDown' ? 1 : SETTINGS_SECTIONS.length - 1)) % SETTINGS_SECTIONS.length]
    open(next.id)
    document.getElementById(`set-tab-${next.id}`)?.focus()
  }
  const title = query ? `${found.length} ${found.length === 1 ? 'setting' : 'settings'}` : SETTINGS_SECTIONS.find((entry) => entry.id === section)!.label
  return (
    <Dialog className="panel sheet settings" aria-label="Settings">
      <nav className="set-nav" aria-label="Settings sections">
        <div className="set-nav-title">Settings</div>
        <SettingsSearchField field={searchField} query={query} onChange={search} found={found} selected={selected} select={setSelected} open={openFound} />
        <div className="set-nav-list" role="tablist" aria-orientation="vertical" aria-label="Settings" onKeyDown={onNavKey}>
          {SETTINGS_SECTIONS.map((entry) => {
            const matches = found.filter((match) => match.section === entry.id).length
            return (
              <button
                key={entry.id}
                id={`set-tab-${entry.id}`}
                role="tab"
                aria-selected={openSection === entry.id}
                tabIndex={section === entry.id ? 0 : -1}
                className={cx('set-nav-item', query && !matches && 'without-match')}
                onClick={() => open(entry.id)}
              >
                <span className="set-nav-icon">{entry.icon ? <Icon name={entry.icon} size={15} stroke={2} /> : <img src={activeLogo} alt="" />}</span>
                {entry.label}
                {matches > 0 && <span className="set-nav-count">{matches}</span>}
              </button>
            )
          })}
        </div>
      </nav>
      <section className="set-main" role="tabpanel" aria-label={title}>
        <header className="set-head">
          <h2 aria-live="polite">{title}</h2>
          <button className="icon-btn" title="Close" onClick={close}>
            <Icon name="x" />
          </button>
        </header>
        <div className="set-body" key={openSection ?? 'search'}>
          {query && <SettingsFound query={query} found={found} selected={selected} open={openFound} />}
          {openSection === 'general' && <General state={state} liveSlot={liveSlot} />}
          {openSection === 'traffic' && <TrafficControl state={state} />}
          {openSection === 'profiles' && <Profiles state={state} />}
          {openSection === 'sync' && <SyncSettings state={state} />}
          {openSection === 'sites' && <SitePermissions state={state} />}
          {openSection === 'import' && <Import state={state} />}
          {openSection === 'extensions' && <ExtensionSettings state={state} />}
          {openSection === 'shortcuts' && <ShortcutSettings shortcuts={state.settings.shortcuts} />}
          {openSection === 'agents' && <AgentSettings state={state} />}
          {openSection === 'about' && <About version={state.appVersion} iconSrc={activeLogo} />}
        </div>
      </section>
    </Dialog>
  )
}

function IconPreview({ liveSlot }: { liveSlot: number }) {
  const [preview, setPreview] = useState<number | null>(null)
  const slot = preview ?? liveSlot
  const time = formatSlotTime(slot)
  const last = DYNAMIC_ICON_SLOTS - 1
  return (
    <Row {...rowText('appIconPreview')} hint={preview === null ? 'Current time' : time}>
      <img className="set-icon-preview" src={dayIcon(slot)} alt="" />
      <input
        type="range"
        className="set-range"
        aria-label="Preview time of day"
        aria-valuetext={time}
        style={{ '--pct': (slot / last) * 100 + '%' } as CSSProperties}
        min={0}
        max={last}
        value={slot}
        onChange={(event) => setPreview(Number(event.target.value))}
      />
      {preview === null ? (
        <span className="set-value">{time}</span>
      ) : (
        <button className="btn" onClick={() => setPreview(null)}>Now</button>
      )}
    </Row>
  )
}

function General({ state, liveSlot }: { state: AppState; liveSlot: number }) {
  const settings = state.settings
  // Local value so the slider stays smooth while main catches up.
  const [width, setWidth] = useState(settings.sidebarWidth)
  const space = activeSpace(state)
  const spaceProfile = state.profiles.find((profile) => profile.id === space.profileId)
  const pct = ((width - SIDEBAR_WIDTH.min) / (SIDEBAR_WIDTH.max - SIDEBAR_WIDTH.min)) * 100
  return (
    <>
      <Group title="Browsing">
        <Row {...rowText('searchEngine')}>
          <Select label="Search engine" value={settings.searchEngine} onChange={(engine) => patch({ searchEngine: engine as SearchEngine })}>
            {(Object.keys(SEARCH_ENGINES) as SearchEngine[]).map((engine) => (
              <option key={engine} value={engine}>
                {SEARCH_ENGINES[engine].name}
              </option>
            ))}
          </Select>
        </Row>
        <ToggleRow {...rowText('adblock')} checked={settings.adblock} onChange={(on) => patch({ adblock: on })} />
        <ToggleRow {...rowText('aiHints')} checked={settings.aiHints} onChange={(on) => patch({ aiHints: on })} />
        {isOffered('aiHintsOff', state) && (
          <Row {...rowText('aiHintsOff')} hint={[...new Set([...settings.aiHintsOff, ...settings.aiHintsQuiet])].join(', ')}>
            <button className="btn" onClick={() => patch({ aiHintsOff: [], aiHintsQuiet: [] })}>
              Show Hints Again
            </button>
          </Row>
        )}
        <Row {...rowText('archiveAfterHours')}>
          <HoursSelect label="Archive unpinned tabs" value={settings.archiveAfterHours} options={ARCHIVE_OPTIONS} onChange={(hours) => patch({ archiveAfterHours: hours })} />
        </Row>
        {isOffered('clearData', state) && (
          <Row {...rowText('clearData')}>
            <button className="btn" onClick={() => dispatch({ type: 'overlay', mode: { kind: 'clear-data' } })}>
              Clear…
            </button>
          </Row>
        )}
      </Group>
      <Group title="Appearance">
        <Row {...rowText('theme')}>
          <Choice className="set-seg set-theme" label="Theme" value={settings.theme} options={themeChoices(state.incognito)} onChange={(theme) => patch({ theme })} />
        </Row>
        <ToggleRow {...rowText('solidLandscapeFrame')} checked={settings.solidLandscapeFrame} onChange={(on) => patch({ solidLandscapeFrame: on })} />
        <Row {...rowText('appIcon')}>
          <Choice className="set-seg" label="App icon" value={settings.appIcon} options={APP_ICON_MODES} onChange={(appIcon) => patch({ appIcon })} />
        </Row>
        {isOffered('appIconPreview', state) && <IconPreview liveSlot={liveSlot} />}
        <Row {...rowText('sidebarWidth')}>
          <input
            type="range"
            className="set-range"
            aria-label="Sidebar width"
            style={{ '--pct': `${pct}%` } as CSSProperties}
            min={SIDEBAR_WIDTH.min}
            max={SIDEBAR_WIDTH.max}
            step={2}
            value={width}
            onChange={(event) => {
              const sidebarWidth = Number(event.target.value)
              setWidth(sidebarWidth)
              patch({ sidebarWidth })
            }}
          />
          <span className="set-value">{width}px</span>
        </Row>
        <ToggleRow {...rowText('sidebarRight')} checked={settings.sidebarRight} onChange={(on) => patch({ sidebarRight: on })} />
        <ToggleRow {...rowText('reduceMotion')} checked={settings.reduceMotion} onChange={(on) => patch({ reduceMotion: on })} />
        {isOffered('addressInSidebar', state) && (
          <ToggleRow {...rowText('addressInSidebar')} checked={settings.addressInSidebar} onChange={(on) => patch({ addressInSidebar: on })} />
        )}
        {isOffered('titleBarLocked', state) && <ToggleRow {...rowText('titleBarLocked')} checked={settings.titleBarLocked} onChange={(on) => patch({ titleBarLocked: on })} />}
      </Group>
      <Group title="Little Window and Peek">
        <ToggleRow {...rowText('littleArcForExternalLinks')} checked={settings.littleArcForExternalLinks} onChange={(on) => patch({ littleArcForExternalLinks: on })} />
        <Row {...rowText('littleCloseAfterHours')}>
          <HoursSelect label="Close Little Windows" value={settings.littleCloseAfterHours} options={LITTLE_CLOSE_OPTIONS} onChange={(hours) => patch({ littleCloseAfterHours: hours })} />
        </Row>
        <Row {...rowText('littleArcProfileId')}>
          <Select label="Little Window profile" value={settings.littleArcProfileId} onChange={(profileId) => patch({ littleArcProfileId: profileId })}>
            <option value="">Current space's profile{spaceProfile ? ` (now: ${spaceProfile.name})` : ''}</option>
            {state.profiles.map((profile) => (
              <option key={profile.id} value={profile.id}>
                {profile.name}
              </option>
            ))}
          </Select>
        </Row>
        <ToggleRow {...rowText('peekPinnedLinks')} checked={settings.peekPinnedLinks} onChange={(on) => patch({ peekPinnedLinks: on })} />
        <ToggleRow {...rowText('floatVideos')} checked={settings.floatVideos} onChange={(on) => patch({ floatVideos: on })} />
      </Group>
      <Group title="Updates">
        <ToggleRow
          {...rowText('autoUpdate')}
          hint={
            state.platform === 'win32'
              ? 'New versions download in the background and install when you restart YARC.'
              : 'You’re told when a new version is out, and install it yourself.'
          }
          checked={settings.autoUpdate}
          onChange={(on) => patch({ autoUpdate: on })}
        />
      </Group>
    </>
  )
}

function TrafficControl({ state }: { state: AppState }) {
  const routes = state.settings.linkRoutes
  const [match, setMatch] = useState('')
  const [spaceId, setSpaceId] = useState(activeSpace(state).id)
  const site = cleanMatch(match)
  const add = () => {
    if (!site) return
    patch({ linkRoutes: [...routes.filter((route) => route.match !== site), { match: site, spaceId }] })
    setMatch('')
  }
  const spaceSelect = (label: string, value: string, onChange: (id: string) => void) => (
    <Select label={label} value={value} onChange={onChange}>
      {state.spaces.map((space) => (
        <option key={space.id} value={space.id}>
          {space.emoji ? `${space.emoji} ` : ''}
          {space.name}
        </option>
      ))}
    </Select>
  )
  return (
    <>
      <p className="set-note">
        Links you open from other apps go to the space of the first rule they match. A site also covers its subdomains; a site with a path (
        <code>github.com/team</code>) only the pages under it. Other links {state.settings.littleArcForExternalLinks ? 'open in a Little Window' : 'open in the current space'}.
      </p>
      <Group>
        {routes.length === 0 && <div className="set-empty">No rules yet.</div>}
        {routes.map((route, index) => (
          <Row key={route.match} title={route.match}>
            {spaceSelect(`Space for ${route.match}`, route.spaceId, (id) => patch({ linkRoutes: routes.map((other, otherIndex) => (otherIndex === index ? { ...other, spaceId: id } : other)) }))}
            <button className="icon-btn" title={`Remove the rule for ${route.match}`} onClick={() => patch({ linkRoutes: routes.filter((_route, otherIndex) => otherIndex !== index) })}>
              <Icon name="x" />
            </button>
          </Row>
        ))}
      </Group>
      <Group title="New rule">
        <div className="set-row">
          <input
            className="set-input"
            aria-label="Site or address"
            placeholder="figma.com"
            spellCheck={false}
            value={match}
            onChange={(event) => setMatch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') add()
            }}
          />
          <div className="set-control">
            {spaceSelect('Space for the new rule', spaceId, setSpaceId)}
            <button className="btn primary" disabled={!site} onClick={add}>
              Add
            </button>
          </div>
        </div>
      </Group>
    </>
  )
}

function Profiles({ state }: { state: AppState }) {
  return (
    <>
      <p className="set-note">
        A profile keeps its own logins, cookies, history, favorites and extensions. Each space uses one profile; several spaces can share one. Change a
        space's profile from its Edit sheet.
      </p>
      <Group>
        {state.profiles.map((profile) => (
          <ProfileRow key={profile.id} profile={profile} state={state} />
        ))}
      </Group>
    </>
  )
}

function ProfileRow({ profile, state }: { profile: Profile; state: AppState }) {
  const [draft, setDraft] = useState(profile.name)
  const spaces = state.spaces.filter((space) => space.profileId === profile.id)
  const commit = () => {
    const name = draft.trim()
    if (!name) return setDraft(profile.name)
    if (name !== profile.name) dispatch({ type: 'renameProfile', id: profile.id, name })
  }
  return (
    <div className="set-row set-profile">
      <span className="set-avatar" style={spaces[0] ? ({ '--avatar': spaces[0].color } as CSSProperties) : undefined}>
        {(draft.trim() || profile.name).charAt(0).toUpperCase()}
      </span>
      <input
        className="set-name"
        aria-label="Profile name"
        title="Rename"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
        }}
      />
      <div className="used-by">
        {spaces.length === 0 && <span className="muted">Not used by any space</span>}
        {spaces.map((space) => (
          <span key={space.id} className="chip">
            {space.emoji ? <span>{space.emoji}</span> : <span className="swatch" style={{ background: space.color, width: 8, height: 8 }} />}
            {space.name}
          </span>
        ))}
      </div>
    </div>
  )
}

function SitePermissions({ state }: { state: AppState }) {
  const groups = state.profiles.map((profile) => ({ profile, rows: state.sitePermissions?.[profile.id] ?? [] }))
  const any = groups.some((group) => group.rows.length)
  return (
    <>
      <p className="set-note">
        What you told sites that asked for something, such as your camera or saving several files. Each profile keeps its own answers. Not Now
        lasts until the page loads again; after three of them the site can’t ask for a week. Forget an answer to be asked again.
      </p>
      {!any && (
        <Group>
          <div className="set-empty">No answers yet.</div>
        </Group>
      )}
      {groups.map(({ profile, rows }) =>
        rows.length ? (
          <Group key={profile.id} title={state.profiles.length > 1 ? profile.name : undefined}>
            {rows.map((row) => (
              <SitePermissionLine key={`${row.origin}|${row.key}`} profileId={profile.id} row={row} />
            ))}
          </Group>
        ) : null
      )}
    </>
  )
}

function SitePermissionLine({ profileId, row }: { profileId: string; row: SitePermissionRow }) {
  const send = (setting: 'allow' | 'block' | 'reset') => dispatch({ type: 'sitePermission', profileId, origin: row.origin, key: row.key, setting })
  const until = row.until ? new Date(row.until).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : ''
  const label = `${permissionLabel(row.key)} for ${siteName(row.origin)}`
  const note = { allow: '', block: '', notNow: ' · not now', quiet: ` · not asking until ${until}` }[row.setting]
  return (
    <Row title={siteName(row.origin)} hint={permissionLabel(row.key) + note}>
      <Select label={label} value={row.setting} onChange={(setting) => send(setting as 'allow' | 'block')}>
        {row.setting === 'notNow' && <option value="notNow">Ask again</option>}
        {row.setting === 'quiet' && <option value="quiet">Blocked for now</option>}
        <option value="allow">Allow</option>
        <option value="block">Block</option>
      </Select>
      <button className="btn" title="Forget this answer: the site asks again next time" onClick={() => send('reset')}>
        Forget
      </button>
    </Row>
  )
}

function Import({ state }: { state: AppState }) {
  return (
    <>
      <p className="set-note">
        Arc has closed, but its files are still on this computer. Bring your spaces, pinned tabs, favorites and history over. You can also pick an Arc folder copied from a Mac
        (<code>~/Library/Application Support/Arc</code>).
      </p>
      <Group>
        <Row {...rowText('importArc')}>
          <button className="btn primary" onClick={() => dispatch({ type: 'import', source: 'arc' })}>
            Import from Arc…
          </button>
        </Row>
        {isOffered('importBoosts', state) && (
          <Row {...rowText('importBoosts')}>
            <button className="btn" onClick={() => dispatch({ type: 'bend', op: 'scanBoosts' })}>
              Bring Boosts from Arc…
            </button>
          </Row>
        )}
        <Row {...rowText('importZen')}>
          <button className="btn" onClick={() => dispatch({ type: 'import', source: 'zen' })}>
            Import from Zen…
          </button>
        </Row>
        <Row {...rowText('importChrome')}>
          <button className="btn" onClick={() => dispatch({ type: 'import', source: 'chrome' })}>
            Import from Chrome / Edge / Brave…
          </button>
        </Row>
        <Row {...rowText('importBookmarks')}>
          <button className="btn" onClick={() => dispatch({ type: 'import', source: 'bookmarks' })}>
            Import Bookmarks File…
          </button>
        </Row>
      </Group>
      <Group>
        <Row {...rowText('exportBookmarks')}>
          <button className="btn" onClick={() => dispatch({ type: 'exportBookmarks' })}>
            Export as Bookmarks…
          </button>
        </Row>
        <Row {...rowText('exportEverything')}>
          <button className="btn" onClick={() => dispatch({ type: 'exportEverything' })}>
            Export Everything…
          </button>
        </Row>
      </Group>
    </>
  )
}

function About({ version, iconSrc }: { version: string; iconSrc: string }) {
  return (
    <div className="set-about">
      <img className="logo" src={iconSrc} alt="" />
      <h2>YARC</h2>
      <p className="set-about-version">{version ? `Version ${version}` : 'Development build'}</p>
      <p>Yarrr! An open-source browser for people who liked Arc. Not affiliated with The Browser Company.</p>
      <p className="set-about-log">
        YARC collects nothing. To help find problems it keeps a log on this computer, which is never sent anywhere.{' '}
        <button type="button" className="set-link" onClick={() => dispatch({ type: 'showLog' })}>
          Show the log file
        </button>
      </p>
    </div>
  )
}
