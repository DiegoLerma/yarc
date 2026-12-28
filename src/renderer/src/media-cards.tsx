import { useState, type MouseEvent } from 'react'
import type { AppState, ID } from '../../shared/types'
import { cx, dispatch, displayHost } from './api'
import { Favicon, Icon } from './icons'
import './media-cards.css'

export function MediaCards({ state }: { state: AppState }) {
  const [open, setOpen] = useState(false)
  const { cards } = state.media
  const shown = new Set(state.layout.views.filter((view) => !view.elsewhere).map((view) => view.id))
  const list = cards.filter((id) => state.live[id] && !shown.has(id))
  if (!list.length) return null
  const newestFirst = [...list].reverse()
  const visible = open ? newestFirst : newestFirst.slice(0, 1)
  return (
    <div
      className={cx('media-cards', open && 'open')}
      data-behind={open ? 0 : Math.min(2, list.length - 1)}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={(event) => event.target.matches(':focus-visible') && setOpen(true)}
      onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setOpen(false)}
    >
      {visible.map((id) => (
        <MediaCard key={id} id={id} state={state} />
      ))}
    </div>
  )
}

function MediaCard({ id, state: { live, media } }: { id: ID; state: AppState }) {
  const { url, title, favicon, playing, muted } = live[id]
  const song = media.songs[id]
  const name = song?.title ?? (title || displayHost(url))
  const words = song?.artist ? `${name}\n${song.artist}` : name
  const send = (op: 'back' | 'toggle' | 'float' | 'dismiss') => (event: MouseEvent) => {
    event.stopPropagation()
    dispatch({ type: 'media', id, op })
  }
  return (
    <div className={cx('media-card', song && 'song')} title={words} role="group" aria-label={name}>
      <div className="media-card-top">
        <button className="media-card-name" onClick={send('back')} aria-label={`Back to Tab: ${words}`}>
          <span className="media-card-art">
            <Favicon url={url} favicon={song?.artwork ?? favicon} className={song?.artwork ? 'media-card-cover' : 'fav-img'} />
          </span>
          <span className="media-card-words">
            <b>{name}</b>
            {song?.artist && <span>{song.artist}</span>}
          </span>
        </button>
        <button className="icon-btn" onClick={send('dismiss')} title="Close (pauses it)">
          <Icon name="x" size={14} />
        </button>
      </div>
      <div className="media-card-controls">
        {media.videos.includes(id) && (
          <button className="icon-btn" onClick={send('float')} title="Float the Video">
            <Icon name="pip" size={17} />
          </button>
        )}
        <button className="icon-btn media-card-play" onClick={send('toggle')} title={playing ? 'Pause' : 'Play'}>
          <Icon name={playing ? 'pause' : 'play'} size={16} />
        </button>
        <button
          className="icon-btn media-card-mute"
          onClick={(event) => {
            event.stopPropagation()
            dispatch({ type: 'mute', id })
          }}
          title={muted ? 'Unmute Tab' : 'Mute Tab'}
        >
          <Icon name={muted ? 'muted' : 'speaker'} size={17} />
        </button>
      </div>
    </div>
  )
}
