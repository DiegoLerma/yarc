import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { AppState, DownloadItemInfo } from '../../../shared/types'
import { arc, cx, dispatch, displayHost } from '../api'
import { Favicon, Icon, type IconName } from '../icons'
import { Dialog } from './Dialog'
import { Empty, ListHead, Pane, Rows, SearchField } from './library-controls'
import { Bends } from './LibraryBends'
import { History } from './LibraryHistory'
import { bytesSoFar, countPinned, formatBytes, groupByDay, timeLabel } from './util'
import './panels.css'
import './settings.css'
import './library.css'

type Tab = 'archive' | 'history' | 'downloads' | 'spaces' | 'bends'

const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: 'archive', label: 'Archive', icon: 'archive' },
  { id: 'history', label: 'History', icon: 'clock' },
  { id: 'downloads', label: 'Downloads', icon: 'download' },
  { id: 'spaces', label: 'Spaces', icon: 'spaces' },
  { id: 'bends', label: 'Bends', icon: 'bend' }
]

export function Library({ state, close, initialTab }: { state: AppState; close: () => void; initialTab?: Tab }) {
  const tabs = state.blankWindow ? TABS.filter((entry) => entry.id !== 'spaces') : TABS
  const [tab, setTab] = useState<Tab>(initialTab ?? 'archive')
  useEffect(() => {
    if (initialTab) setTab(initialTab)
  }, [initialTab])
  const activeTab = tabs.some((entry) => entry.id === tab) ? tab : 'archive'
  const counts: Partial<Record<Tab, number>> = { archive: state.archive.length, downloads: state.downloads.length, spaces: state.spaces.length, bends: state.bends?.rows?.length }
  const arrowed = useRef(false)
  const onNavKey = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const next = tabs[(tabs.findIndex((entry) => entry.id === activeTab) + (event.key === 'ArrowDown' ? 1 : tabs.length - 1)) % tabs.length]
    arrowed.current = true
    setTab(next.id)
  }
  // After the list's search field took the keyboard as it mounted, so the next arrow key still moves between lists.
  useEffect(() => {
    if (arrowed.current) document.getElementById(`lib-tab-${activeTab}`)?.focus()
    arrowed.current = false
  }, [activeTab])
  return (
    <Dialog className="panel sheet settings library" aria-label="Library">
      <nav className="set-nav" role="tablist" aria-orientation="vertical" aria-label="Library" onKeyDown={onNavKey}>
        <div className="set-nav-title">Library</div>
        {tabs.map((entry) => (
          <button
            key={entry.id}
            id={`lib-tab-${entry.id}`}
            role="tab"
            aria-selected={activeTab === entry.id}
            tabIndex={activeTab === entry.id ? 0 : -1}
            className="set-nav-item"
            onClick={() => setTab(entry.id)}
          >
            <span className="set-nav-icon">
              <Icon name={entry.icon} size={15} stroke={2} />
            </span>
            {entry.label}
            {!!counts[entry.id] && <span className="set-nav-count">{counts[entry.id]}</span>}
          </button>
        ))}
      </nav>
      <section className="set-main" role="tabpanel" aria-labelledby={`lib-tab-${activeTab}`} key={activeTab}>
        {activeTab === 'archive' && <Archive state={state} close={close} />}
        {activeTab === 'history' && <History state={state} close={close} />}
        {activeTab === 'downloads' && <Downloads state={state} close={close} />}
        {activeTab === 'spaces' && <Spaces state={state} close={close} />}
        {activeTab === 'bends' && <Bends state={state} close={close} />}
      </section>
    </Dialog>
  )
}

function Archive({ state, close }: { state: AppState; close: () => void }) {
  const [query, setQuery] = useState('')
  const spaceList = state.blankWindow?.spaces ?? state.spaces
  const spaces = useMemo(() => new Map(spaceList.map((space) => [space.id, space])), [spaceList])
  const days = useMemo(() => {
    const wanted = query.trim().toLowerCase()
    const matching = state.archive
      .filter((tab) => !wanted || tab.title.toLowerCase().includes(wanted) || tab.url.toLowerCase().includes(wanted))
      .sort((one, other) => other.archivedAt - one.archivedAt)
    return groupByDay(matching, (tab) => tab.archivedAt)
  }, [state.archive, query])
  const clear = () => dispatch({ type: 'archiveClear', ask: true })
  return (
    <Pane
      title="Archive"
      close={close}
      actions={
        <button className="btn" onClick={clear} disabled={state.archive.length === 0}>
          Clear Archive…
        </button>
      }
      head={
        <ListHead>
          <SearchField placeholder="Search archived tabs" value={query} onChange={setQuery} />
        </ListHead>
      }
    >
      {days.length === 0 &&
        (query ? (
          <Empty icon="search" title="No archived tabs match" />
        ) : (
          <Empty icon="archive" title="Nothing archived yet">
            Tabs you close, and Today tabs you leave untouched, wait here to be opened again.
          </Empty>
        ))}
      {days.map((day) => (
        <Rows key={day.key} title={day.label}>
          {day.items.map((tab) => {
            const space = spaces.get(tab.spaceId)
            const restore = () => dispatch({ type: 'archiveRestore', id: tab.id })
            return (
              <div
                key={tab.id}
                className="lib-row click"
                role="link"
                tabIndex={0}
                title={tab.url}
                onClick={restore}
                onKeyDown={(event) => event.key === 'Enter' && restore()}
              >
                <time>{timeLabel(tab.archivedAt)}</time>
                <Favicon url={tab.url} favicon={tab.favicon} />
                <span className="lib-title">
                  {tab.title || tab.url}
                  <small>{displayHost(tab.url)}</small>
                </span>
                {space && spaceList.length > 1 && (
                  <span className="lib-chip" title={`Closed in ${space.name}`}>
                    <span className="lib-dot" style={{ background: space.color }} />
                    <span>{space.name}</span>
                  </span>
                )}
              </div>
            )
          })}
        </Rows>
      ))}
    </Pane>
  )
}

const FILE_KINDS: [IconName, RegExp][] = [
  ['image', /\.(avif|gif|heic|jpe?g|png|svg|webp)$/i],
  ['speaker', /\.(aac|flac|m4a|mp3|ogg|wav)$/i],
  ['play', /\.(mkv|mov|mp4|webm)$/i],
  ['list', /\.(csv|numbers|ods|tsv|xlsx?)$/i],
  ['note', /\.(docx?|epub|md|odt|pages|pdf|pptx?|rtf|txt)$/i]
]

const kindIcon = (filename: string): IconName => FILE_KINDS.find(([, names]) => names.test(filename))?.[0] ?? 'download'

function downloadStatus({ state, received, total, paused, timeLeft, failure, url, startedAt, missing }: DownloadItemInfo): string {
  if (state === 'interrupted') return `Failed · ${failure}`
  if (state !== 'progressing') {
    const what = state === 'cancelled' ? 'Cancelled' : missing ? 'Moved or deleted' : formatBytes(total || received)
    return [what, displayHost(url.replace(/^blob:/, '')), timeLabel(startedAt)].filter(Boolean).join(' · ')
  }
  const amount = total > 0 ? bytesSoFar(received, total) : formatBytes(received)
  if (paused) return `Paused, ${amount}`
  return timeLeft ? `${amount} · ${timeLeft}` : amount
}

function DownloadRow({ download }: { download: DownloadItemInfo }) {
  const { id, filename, state, received, total, paused, missing, address } = download
  const ready = state === 'completed' && !missing
  const running = state === 'progressing'
  const open = (reveal?: boolean) => dispatch({ type: 'downloadOpen', id, reveal })
  const button = (label: string, press: () => void, look = 'btn') => (
    <button
      className={look}
      aria-label={`${label} ${filename}`}
      onClick={(event) => {
        event.stopPropagation()
        press()
      }}
    >
      {label}
    </button>
  )
  return (
    <div
      className={cx('lib-row tall', ready && 'click', missing && 'gone')}
      role={ready ? 'link' : undefined}
      tabIndex={ready ? 0 : undefined}
      title={download.path || download.url}
      draggable={ready}
      onDragStart={(event) => {
        event.preventDefault()
        arc.dragDownload(id)
      }}
      onClick={() => ready && open()}
      onKeyDown={(event) => ready && event.key === 'Enter' && event.target === event.currentTarget && open()}
    >
      <span className={cx('lib-tile', state === 'interrupted' && 'failed')}>
        <Icon name={kindIcon(filename)} size={15} stroke={2} />
      </span>
      <span className="lib-text">
        <span className="lib-title">{filename}</span>
        {running && (
          <span className={cx('progress', total <= 0 && 'indeterminate', paused && 'paused')}>
            <span style={total > 0 ? { width: `${Math.min(100, (received / total) * 100)}%` } : undefined} />
          </span>
        )}
        <small>{downloadStatus(download)}</small>
      </span>
      {ready && (
        <button
          className="icon-btn lib-hover"
          title="Show in Folder"
          aria-label={`Show ${filename} in Folder`}
          onClick={(event) => {
            event.stopPropagation()
            open(true)
          }}
        >
          <Icon name="folder" />
        </button>
      )}
      {ready && button('Open', open)}
      {running && (paused ? button('Resume', () => dispatch({ type: 'downloadResume', id }), 'btn primary') : button('Pause', () => dispatch({ type: 'downloadPause', id })))}
      {running && button('Cancel', () => dispatch({ type: 'downloadCancel', id }))}
      {!running && state !== 'completed' && address && button('Try Again', () => dispatch({ type: 'downloadResume', id }))}
    </div>
  )
}

function Downloads({ state, close }: { state: AppState; close: () => void }) {
  const days = useMemo(() => groupByDay([...state.downloads].sort((one, other) => other.startedAt - one.startedAt), (download) => download.startedAt), [state.downloads])
  const anyDone = state.downloads.some((download) => download.state !== 'progressing')
  return (
    <Pane
      title="Downloads"
      close={close}
      actions={
        <button className="btn" disabled={!anyDone} onClick={() => dispatch({ type: 'downloadsClear' })}>
          Clear List
        </button>
      }
    >
      {days.length === 0 && (
        <Empty icon="download" title="No downloads yet">
          Files you download show up here, ready to open or drag out.
        </Empty>
      )}
      {days.map((day) => (
        <Rows key={day.key} title={day.label}>
          {day.items.map((download) => (
            <DownloadRow key={download.id} download={download} />
          ))}
        </Rows>
      ))}
    </Pane>
  )
}

function Spaces({ state, close }: { state: AppState; close: () => void }) {
  const profiles = useMemo(() => new Map(state.profiles.map((profile) => [profile.id, profile.name])), [state.profiles])
  return (
    <Pane
      title="Spaces"
      close={close}
      actions={
        <button className="btn primary" onClick={() => dispatch({ type: 'overlay', mode: { kind: 'space-editor' } })}>
          New Space
        </button>
      }
    >
      <Rows>
        {state.spaces.map((space) => {
          const current = space.id === state.activeSpaceId
          const pinned = countPinned(space.pinned)
          const switchTo = () => {
            dispatch({ type: 'switchSpace', id: space.id })
            close()
          }
          return (
            <div
              key={space.id}
              className="lib-row tall click"
              role="link"
              tabIndex={0}
              onClick={switchTo}
              onKeyDown={(event) => event.key === 'Enter' && event.target === event.currentTarget && switchTo()}
            >
              <span className="lib-tile space" style={{ background: `color-mix(in oklab, ${space.color} 22%, transparent)` }}>
                {space.emoji ? space.emoji : <span className="lib-dot" style={{ background: space.color }} />}
              </span>
              <span className="lib-text">
                <span className="lib-title">{space.name}</span>
                <small>
                  {profiles.get(space.profileId) ?? 'Unknown profile'} · {pinned} pinned · {space.today.length} today
                </small>
              </span>
              {current && <span className="lib-chip current">Current</span>}
              <button
                className="btn"
                onClick={(event) => {
                  event.stopPropagation()
                  dispatch({ type: 'overlay', mode: { kind: 'space-editor', spaceId: space.id } })
                }}
              >
                Edit
              </button>
            </div>
          )
        })}
      </Rows>
    </Pane>
  )
}
