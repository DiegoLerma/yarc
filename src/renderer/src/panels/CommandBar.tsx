import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { commandBarRows } from '../../../shared/command-bar-rows'
import { WORTH_KNOWING } from '../../../shared/get-started'
import type { CommandId } from '../../../shared/keymap'
import { looksLikeAMessage } from '../../../shared/message'
import { matchSiteSearch, siteSearchUrl, type SiteSearch } from '../../../shared/site-search'
import type { AppState, OverlayMode, SearchResult } from '../../../shared/types'
import { arc, cx, dispatch, displayHost, isMac, shortcutLabel } from '../api'
import { Favicon, Icon, type IconName } from '../icons'
import { usePointerMoved } from '../pointer-moved'
import './command-bar.css'

const PLACEHOLDER = { tab: 'Search or Enter URL…', split: 'Open in split view…', current: 'Edit URL or search…' }

const completionText = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')

const KIND_ICON: Partial<Record<SearchResult['kind'], IconName>> = {
  suggestion: 'search',
  history: 'clock',
  pastSearch: 'clock',
  command: 'command',
  url: 'globe',
  archive: 'archive',
  canvas: 'canvas'
}

const ENTER = isMac ? '↩' : 'Enter'
const REMOVE_KEYS = isMac ? '⌥⌘⌫' : 'Shift+Delete'
// ⇧⌫ on a Mac only deletes a letter: its ⌫ is the key other keyboards call Backspace.
const removesRow = ({ key, shiftKey, altKey, metaKey }: React.KeyboardEvent) => (key === 'Delete' && shiftKey) || (isMac && key === 'Backspace' && altKey && metaKey)
const isAsTyped = ({ id }: SearchResult) => /^(search|url):/.test(id)
const isInText = ({ id }: SearchResult) => id === 'addresses'
const asPasted = (rows: SearchResult[]) => [
  ...rows.filter(isInText),
  ...rows.filter(isAsTyped).map((row) => ({ ...row, rememberAs: undefined })),
  ...rows.filter((row) => !isInText(row) && !isAsTyped(row))
]
const isHistoryRow = ({ kind }: SearchResult) => kind === 'history' || kind === 'pastSearch'
const canRemove = (result: SearchResult) => isHistoryRow(result) || (!!result.pickedBefore && !isAsTyped(result))
const ignoreSecondClick = (event: React.MouseEvent) => event.detail > 1 && event.stopPropagation()

const isTabResult = (result: SearchResult) => result.kind === 'tab' || result.kind === 'pinned' || result.kind === 'favorite'

export function CommandBar({ state, mode, close }: { state: AppState; mode: Extract<OverlayMode, { kind: 'command' }>; close: () => void }) {
  const [query, setQuery] = useState(mode.initial ?? '')
  const [local, setLocal] = useState<{ query: string; items: SearchResult[] }>()
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [sel, setSel] = useState(0)
  const [suffix, setSuffix] = useState('')
  const [removedTitle, setRemovedTitle] = useState('')
  const [site, setSite] = useState<{ site: SiteSearch; backspaceRestores: string }>()
  const [completing, setCompleting] = useState(false)
  const [pasted, setPasted] = useState(false)
  const pickedLowerRow = useRef(false)
  const holdsPastedMessage = useRef(false)
  const submitToken = useRef(0)
  const input = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const target = mode.target ?? 'tab'
  const listId = useId()
  const pointerMoved = usePointerMoved()
  const rowId = (index: number) => `${listId}-${index}`

  useEffect(
    () => () => {
      submitToken.current += 1
    },
    []
  )

  useLayoutEffect(() => {
    input.current?.focus()
    if (mode.editCurrent) input.current?.select()
  }, [mode.editCurrent])

  useEffect(() => {
    if (site) return
    if (query.length < 2) holdsPastedMessage.current = false
    let alive = true
    void arc.search(query).then((items) => {
      if (!alive) return
      setLocal({ query, items })
      setSel(0)
    })
    const suggest = async () => (holdsPastedMessage.current ? [] : arc.suggest(query))
    const suggestTimer = setTimeout(() => void suggest().then((fetched) => alive && !pickedLowerRow.current && setSuggestions(fetched)), 120)
    return () => {
      alive = false
      clearTimeout(suggestTimer)
    }
  }, [query, site])

  const results = useMemo(() => {
    if (site) {
      const words = query.trim()
      return words ? [{ kind: 'suggestion', id: 'site', title: words, subtitle: `Search ${site.site.name}`, url: siteSearchUrl(site.site, words) } satisfies SearchResult] : []
    }
    return local ? commandBarRows(local.query, pasted ? asPasted(local.items) : local.items, suggestions) : []
  }, [local, suggestions, site, query, pasted])

  const tabSite = site ? undefined : matchSiteSearch(query)

  useEffect(() => {
    if (!completing || !query || site) return setSuffix('')
    if (local?.query !== query) return
    const top = results[0]
    if (!top?.url || !/^https?:/i.test(top.url)) return setSuffix('')
    const shown = completionText(top.url)
    setSuffix(shown.toLowerCase().startsWith(query.toLowerCase()) ? shown.slice(query.length) : '')
  }, [results, query, site, local, completing])

  useLayoutEffect(() => {
    if (suffix) input.current?.setSelectionRange(query.length, query.length + suffix.length)
  }, [suffix, query])

  useEffect(() => {
    pickedLowerRow.current = sel > 0
    listRef.current?.querySelector('.result.sel')?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  const placeFor = ({ shiftKey, altKey }: { shiftKey: boolean; altKey: boolean }) => (shiftKey ? 'split' : altKey ? 'tab' : target)

  const run = (result: SearchResult | undefined, where: typeof target) => {
    submitToken.current += 1
    if (result?.rememberAs) dispatch({ type: 'rememberPick', typed: query, targets: result.rememberAs })
    if (!result) {
      const url = site ? `https://${site.site.keyword}` : query.trim() ? query : ''
      if (url) dispatch({ type: 'open', url, where, splitAt: mode.splitAt })
      return
    }
    if (isTabResult(result) && result.target) {
      if (where === 'split') return dispatch({ type: 'splitWith', id: result.target, at: mode.splitAt })
      close()
      dispatch({ type: 'activate', id: result.target })
      return
    }
    if (result.action) {
      if (result.action.type !== 'overlay') close()
      return dispatch(result.action)
    }
    if (result.kind === 'command' && result.target) return dispatch({ type: 'command', id: result.target })
    if (result.kind === 'canvas' && result.target) {
      close()
      dispatch({ type: 'activate', id: result.target })
      return
    }
    if (result.kind === 'archive' && result.target) return dispatch({ type: 'archiveRestore', id: result.target })
    dispatch({ type: 'open', url: result.url ?? result.title, addedHttps: result.addedHttps, where, splitAt: mode.splitAt })
  }

  const remove = (removed: SearchResult) => {
    dispatch({ type: 'removeSuggestion', typed: query, row: removed })
    setCompleting(false)
    setRemovedTitle(removed.title)
    setLocal((shown) => shown && { ...shown, items: shown.items.filter((result) => result.id !== removed.id) })
    setSel((selected) => Math.min(selected, results.length - 2))
  }

  const hideGetStarted = () => {
    dispatch({ type: 'hideGetStarted' })
    setLocal((shown) => shown && { ...shown, items: shown.items.filter((result) => !result.section) })
    setSel(0)
    input.current?.focus()
  }

  const placeholder = site ? `Search ${site.site.name}…` : PLACEHOLDER[target]

  return (
    <div
      className={cx('panel command', mode.place && 'placed')}
      role="dialog"
      aria-label="Command Bar"
      style={mode.place ? ({ left: mode.place.x, top: mode.place.y, width: mode.place.width, '--bar-top': `${mode.place.y}px` } as CSSProperties) : undefined}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="field">
        <Icon name="search" size={18} />
        {site ? (
          <span className="site-chip">
            <Favicon url={`https://${site.site.keyword}`} favicon={site.site.favicon} />
            {site.site.name}
          </span>
        ) : null}
        <input
          ref={input}
          value={query + suffix}
          placeholder={placeholder}
          role="combobox"
          aria-expanded={results.length > 0}
          aria-controls={listId}
          aria-autocomplete="both"
          aria-activedescendant={results[sel] && rowId(sel)}
          spellCheck={false}
          onChange={(event) => {
            const value = event.target.value
            const { inputType, isComposing } = event.nativeEvent as InputEvent
            const isPaste = !!inputType?.startsWith('insertFrom')
            const typed = !isComposing && !isPaste && inputType?.startsWith('insert')
            const shown = query + suffix
            const typedThroughCompletion = typed && suffix && shown.toLowerCase().startsWith(value.toLowerCase())
            const tookCompletionBack = !typed && !isPaste && suffix && value === query
            submitToken.current += 1
            setSel(tookCompletionBack ? results.findIndex(isAsTyped) : 0)
            setCompleting(typed)
            setPasted(isPaste)
            setSuffix(typedThroughCompletion ? shown.slice(value.length) : '')
            setQuery(value)
          }}
          onPaste={(event) => (holdsPastedMessage.current ||= looksLikeAMessage(event.clipboardData.getData('text')))}
          onDrop={(event) => (holdsPastedMessage.current ||= looksLikeAMessage(event.dataTransfer.getData('text')))}
          onCompositionEnd={(event) => setCompleting(event.data !== '')}
          onKeyDown={(event) => {
            if (event.key === 'Tab' && !event.shiftKey && tabSite) {
              event.preventDefault()
              submitToken.current += 1
              setCompleting(false)
              setSite({ site: tabSite, backspaceRestores: query })
              setQuery('')
              setSuffix('')
              setSel(0)
            } else if (event.key === 'Tab' && site) {
              event.preventDefault()
            } else if (event.key === 'Tab') {
              event.preventDefault()
              if (results.length) setSel((selected) => (selected + (event.shiftKey ? -1 : 1) + results.length) % results.length)
            } else if (event.key === 'Backspace' && site && !query) {
              event.preventDefault()
              submitToken.current += 1
              setCompleting(false)
              setQuery(site.backspaceRestores)
              setSite(undefined)
              setSel(0)
            } else if (suffix && (event.key === 'ArrowRight' || event.key === 'End')) {
              submitToken.current += 1
              setCompleting(false)
              setQuery(query + suffix)
              setSuffix('')
              setSel(0)
            } else if (event.key === 'ArrowDown') {
              event.preventDefault()
              setSel((selected) => (results.length ? Math.min(results.length - 1, selected + 1) : 0))
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              setSel((selected) => Math.max(0, selected - 1))
            } else if (removesRow(event) && results[sel] && canRemove(results[sel])) {
              event.preventDefault()
              remove(results[sel])
            } else if (event.key === 'Enter') {
              event.preventDefault()
              const where = placeFor(event)
              if (site || local?.query === query) return run(results[sel], where)
              const token = ++submitToken.current
              void arc
                .search(query)
                .then((found) => {
                  if (submitToken.current === token) run((pasted ? asPasted(found) : found)[0], where)
                })
                .catch(() => {
                  if (submitToken.current === token) run(undefined, where)
                })
            }
          }}
        />
        {tabSite ? (
          <span className="tab-hint">
            Search {tabSite.name} <kbd className="kbd">Tab</kbd>
          </span>
        ) : null}
        {target === 'split' ? <span className="target">Split View</span> : null}
      </div>
      {results.length > 0 ? (
        <div className="results" ref={listRef} id={listId} role="listbox" aria-label="Results">
          {results.map((result, index) => (
            <Fragment key={result.id}>
              {result.section && result.section !== results[index - 1]?.section ? (
                <header className="get-started">
                  <h2 className="section" role="presentation">{result.section}</h2>
                  <button type="button" title="Hide these first steps for good" onClick={hideGetStarted}>
                    Hide
                  </button>
                </header>
              ) : null}
              <ResultRow
                id={rowId(index)}
                result={result}
                selected={index === sel}
                activeSpaceId={state.activeSpaceId}
                opensBeside={target === 'split'}
                onHover={() => pointerMoved() && setSel(index)}
                onClick={(event) => run(result, placeFor(event))}
                onRemove={canRemove(result) ? () => remove(result) : undefined}
              />
            </Fragment>
          ))}
        </div>
      ) : null}
      <span className="only-spoken" role="status">
        {removedTitle && `${removedTitle} removed`}
      </span>
      {!query && !site && !state.incognito && !state.blankWindow ? <WorthKnowing used={state.getStartedUsed ?? []} /> : null}
    </div>
  )
}

function WorthKnowing({ used }: { used: string[] }) {
  const notUsedYet = WORTH_KNOWING.filter(({ id }) => !used.includes(id))
  return notUsedYet.length === 0 ? null : (
    <section className="worth-knowing" aria-labelledby="worth-knowing">
      <h2 id="worth-knowing" className="section">
        Worth knowing
      </h2>
      <div className="worth-knowing-keys">
        {notUsedYet.map(({ id, label }) => (
          <span key={id} className="worth-knowing-key">
            <kbd className="kbd">{shortcutLabel(id)}</kbd>
            {label}
          </span>
        ))}
      </div>
    </section>
  )
}

function hintFor(result: SearchResult, selected: boolean, activeSpaceId: string) {
  if (isTabResult(result)) return result.spaceId && result.spaceId !== activeSpaceId ? 'Switch to Space & Tab' : 'Switch to Tab'
  if (result.kind === 'command') return (result.target && shortcutLabel(result.target as CommandId)) || (selected ? ENTER : '')
  if (result.kind === 'canvas') return result.spaceId && result.spaceId !== activeSpaceId ? 'Switch to Space & Canvas' : 'Open Canvas'
  if (result.kind === 'archive') return 'Restore'
  return ''
}

function ResultRow({
  id,
  result,
  selected,
  activeSpaceId,
  opensBeside,
  onHover,
  onClick,
  onRemove
}: {
  id: string
  result: SearchResult
  selected: boolean
  activeSpaceId: string
  opensBeside: boolean
  onHover: () => void
  onClick: (event: React.MouseEvent) => void
  onRemove?: () => void
}) {
  const icon = result.kind === 'history' && result.favicon ? undefined : (result.icon ?? KIND_ICON[result.kind])
  const isTab = isTabResult(result)
  const hint = isTab && opensBeside ? 'Open Beside' : hintFor(result, selected, activeSpaceId)
  const subtitle = isTab ? '' : result.kind === 'history' && result.url ? <bdi>— {displayHost(result.url)}</bdi> : result.subtitle
  return (
    <div
      id={id}
      className={cx('result', selected && 'sel', result.kind === 'command' && 'does')}
      role="option"
      aria-selected={selected}
      aria-keyshortcuts={onRemove && (isMac ? 'Alt+Meta+Backspace' : 'Shift+Delete')}
      onClickCapture={ignoreSecondClick}
      onMouseMove={selected ? undefined : onHover}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      <span className="ico">
        {result.space ? result.space.emoji || <span className="dot" style={{ background: result.space.color }} /> : icon ? <Icon name={icon} /> : <Favicon url={result.url ?? ''} favicon={result.favicon} />}
      </span>
      <span className="text">
        <span className="t">{result.title}</span>
        {subtitle ? <span className="s">{subtitle}</span> : null}
      </span>
      {hint ? <span className="hint">{hint}</span> : null}
      {isTab ? (
        <span className="go">
          <Icon name="forward" size={14} />
        </span>
      ) : null}
      {onRemove ? (
        <button
          type="button"
          className="go remove"
          tabIndex={-1}
          title={`Remove from ${isHistoryRow(result) ? 'History' : 'Suggestions'} (${REMOVE_KEYS})`}
          onClick={(event) => {
            event.stopPropagation()
            onRemove()
          }}
        >
          <Icon name="x" size={14} />
        </button>
      ) : null}
    </div>
  )
}
