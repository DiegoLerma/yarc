import { useEffect, useMemo, useRef, useState } from 'react'
import type { HistoryDevice, HistoryRow } from '../../../shared/ipc'
import type { AppState } from '../../../shared/types'
import { activeSpace, arc, dispatch, displayHost } from '../api'
import { Favicon, Icon } from '../icons'
import { Choice } from './Choice'
import { Empty, ListHead, Pane, Rows, SearchField } from './library-controls'
import { groupByDay, plainAddress, timeLabel } from './util'

const PAGE = 200
const EVERY_DEVICE = undefined

/** Visits in a row that read the same: reloads, and the steps of a sign-in. */
interface Entry {
  label: string
  newest: HistoryRow
  urls: Set<string>
  visits: number
}

function entriesOf(rows: HistoryRow[]): Entry[] {
  const entries: Entry[] = []
  for (const row of rows) {
    const label = row.title || plainAddress(row.url)
    const last = entries.at(-1)
    if (last && last.label === label && last.newest.device === row.device && displayHost(last.newest.url) === displayHost(row.url)) {
      last.urls.add(row.url)
      last.visits++
    } else entries.push({ label, newest: row, urls: new Set([row.url]), visits: 1 })
  }
  return entries
}

const thisComputer = (device: HistoryDevice) => (device.platform === 'mac' ? 'This Mac' : 'This computer')

export function History({ state, close }: { state: AppState; close: () => void }) {
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<string | undefined>(EVERY_DEVICE)
  const [devices, setDevices] = useState<HistoryDevice[]>([])
  const [rows, setRows] = useState<HistoryRow[]>([])
  const [more, setMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const request = useRef(0)
  const shown = useRef(0)
  const end = useRef<HTMLDivElement>(null)
  const profileId = activeSpace(state).profileId
  const profile = state.profiles.find((candidate) => candidate.id === profileId)
  const lastSync = state.historySync.state === 'on' ? state.historySync.lastSync : undefined
  const deviceNames = useMemo(() => new Map(devices.map((device) => [device.id, device.name])), [devices])
  const several = devices.length > 1
  const device = several && devices.some((candidate) => candidate.id === scope) ? scope : EVERY_DEVICE
  const appliedSync = useRef(lastSync)
  shown.current = rows.length
  const asked = useRef({ query, device })
  asked.current = { query, device }

  const load = async (from: number, atLeast: number) => {
    const id = ++request.current
    setLoading(true)
    const loaded: HistoryRow[] = []
    let last = PAGE
    const now = asked.current
    while (loaded.length < atLeast && last === PAGE) {
      const page = await arc.history(now.query, from + loaded.length, now.device)
      if (id !== request.current) return
      loaded.push(...page)
      last = page.length
    }
    setRows((before) => (from ? [...before, ...loaded] : loaded))
    setMore(last === PAGE)
    setLoading(false)
  }

  useEffect(() => {
    const waitForTyping = setTimeout(() => void load(0, PAGE), 150)
    return () => clearTimeout(waitForTyping)
  }, [query, device, profileId])

  useEffect(() => void arc.historyDevices().then(setDevices), [profileId, lastSync])

  useEffect(() => {
    if (appliedSync.current === lastSync) return
    appliedSync.current = lastSync
    void load(0, Math.max(PAGE, shown.current))
  }, [lastSync])

  useEffect(() => {
    const node = end.current
    if (!node || !more) return
    const atEnd = new IntersectionObserver(([entry]) => entry?.isIntersecting && void load(shown.current, PAGE))
    atEnd.observe(node)
    return () => atEnd.disconnect()
  }, [more, rows.length, query, device])

  const remove = async (entry: Entry) => {
    setRows((before) => before.filter((row) => !entry.urls.has(row.url)))
    await Promise.all([...entry.urls].map((url) => arc.deleteHistory(url)))
    await load(0, Math.max(PAGE, shown.current))
  }

  const open = (url: string) => {
    dispatch({ type: 'open', url, where: 'tab' })
    close()
  }

  const days = useMemo(() => groupByDay(rows, (row) => row.time).map((day) => ({ ...day, entries: entriesOf(day.items) })), [rows])
  const scopeName = device === EVERY_DEVICE ? undefined : device === '' ? 'this computer' : deviceNames.get(device)

  return (
    <Pane
      title="History"
      summary={state.profiles.length > 1 ? `${profile?.name ?? 'Current'} profile` : undefined}
      actions={
        !state.incognito && (
          <button className="btn" onClick={() => dispatch({ type: 'overlay', mode: { kind: 'clear-data' } })}>
            Clear…
          </button>
        )
      }
      close={close}
      head={
        <ListHead>
          <SearchField placeholder="Search history" value={query} onChange={setQuery} />
          {several && (
            <Choice
              className="lib-pills"
              label="Device"
              value={device}
              options={[
                { value: EVERY_DEVICE, label: 'All devices' },
                ...devices.map((candidate) => ({
                  value: candidate.id,
                  title: candidate.name,
                  label: <><Icon name="screen" size={13} />{candidate.id === '' ? thisComputer(candidate) : candidate.name}</>
                }))
              ]}
              onChange={setScope}
            />
          )}
        </ListHead>
      }
    >
      {!loading &&
        rows.length === 0 &&
        (query ? (
          <Empty icon="search" title="Nothing in history matches" />
        ) : scopeName ? (
          <Empty icon="screen" title={`Nothing visited on ${scopeName} yet`} />
        ) : (
          <Empty icon="clock" title="No history yet">
            Pages you visit show up here.
          </Empty>
        ))}
      {days.map((day) => (
        <Rows key={day.key} title={day.label}>
          {day.entries.map((entry) => {
            const { url, time, title, favicon } = entry.newest
            const from = entry.newest.device
            return (
              <div
                key={`${url}-${time}`}
                className="lib-row click"
                role="link"
                tabIndex={0}
                title={url}
                onClick={() => open(url)}
                onKeyDown={(event) => event.key === 'Enter' && event.target === event.currentTarget && open(url)}
              >
                <time>{timeLabel(time)}</time>
                <Favicon url={url} favicon={favicon} />
                <span className="lib-title">
                  {entry.label}
                  {title && <small>{displayHost(url)}</small>}
                  {entry.visits > 1 && <small>{entry.visits} visits</small>}
                </span>
                {several && device === EVERY_DEVICE && from !== '' && (
                  <button
                    className="lib-chip"
                    title={`Show only ${deviceNames.get(from) ?? 'this device'}`}
                    onClick={(event) => {
                      event.stopPropagation()
                      setScope(from)
                    }}
                  >
                    <Icon name="screen" size={12} />
                    <span>{deviceNames.get(from) ?? 'Another computer'}</span>
                  </button>
                )}
                <button
                  className="icon-btn lib-hover"
                  title="Remove from history"
                  onClick={(event) => {
                    event.stopPropagation()
                    void remove(entry)
                  }}
                >
                  <Icon name="x" size={14} />
                </button>
              </div>
            )
          })}
        </Rows>
      ))}
      {more && <div ref={end} className="lib-more" />}
    </Pane>
  )
}
