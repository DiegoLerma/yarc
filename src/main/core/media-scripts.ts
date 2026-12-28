const MEDIA = 'data-yarc-media'
const FLOAT = 'data-yarc-float'
/** So YARC removes only a popover attribute it added. */
const OWN_POPOVER = 'data-yarc-popover'
const HELD = 'data-yarc-held'
const CLICKED = 'data-yarc-clicked'

/** A popover sits in the top layer, outside every ancestor's transform and overflow, whatever the site's player looks like. */
export const FLOAT_CSS = `
video[${FLOAT}]:popover-open {
  position: fixed !important; inset: 0 !important; margin: 0 !important; padding: 0 !important; border: 0 !important;
  width: 100vw !important; height: 100vh !important; max-width: none !important; max-height: none !important;
  min-width: 0 !important; min-height: 0 !important; transform: none !important; translate: none !important; scale: none !important;
  border-radius: 0 !important; object-fit: contain !important; background: #000 !important; opacity: 1 !important; visibility: visible !important;
  clip-path: none !important; filter: none !important; overflow: hidden !important;
}
video[${FLOAT}]::backdrop { background: #000 !important; }
video[${FLOAT}]::-webkit-media-controls { display: none !important; }
html:has(video[${FLOAT}]) { overflow: hidden !important; }
`

/** Where videos and sounds are: on the page, and in the reader in front of it, which only a script in its own world finds. */
const PLACES = 'const places = [document, globalThis.yarcReader?.shadow].filter((place) => place)'

const PLAYING_VIDEO = `
${PLACES}
const recordings = (among = places) => among.flatMap((place) => [...place.querySelectorAll('video, audio')])
const playingVideo = (among) => {
  const area = (v) => { const r = v.getBoundingClientRect(); return r.width * r.height }
  return recordings(among)
    .filter((v) => !v.paused && !v.ended && v.readyState >= 2 && v.videoWidth > 0 && !v.disablePictureInPicture)
    .sort((a, b) => area(b) - area(a))[0]
}
const playingIn = (place) => playingVideo([place]) || recordings([place]).find((m) => !m.paused && !m.ended)
const playingMedia = () => playingIn(places.at(-1)) || playingIn(document)
const marked = () => recordings().find((m) => m.hasAttribute('${MEDIA}'))
`

export const PROBE = `(() => {${PLAYING_VIDEO}
  const media = playingMedia()
  if (!media) return null
  for (const m of recordings()) if (m !== media) m.removeAttribute('${MEDIA}')
  media.setAttribute('${MEDIA}', '')
  return media instanceof HTMLVideoElement && media === playingVideo([media.getRootNode()]) ? { width: media.videoWidth, height: media.videoHeight } : 'audio'
})()`

/** Pages close the popover now and then (YouTube moves its video in the DOM), so it opens again at once. */
export const LIFT = `(() => {${PLAYING_VIDEO}
  const old = marked()
  const v = old instanceof HTMLVideoElement && old.isConnected ? old : playingVideo()
  if (!v) return null
  if (v !== old) { old?.removeAttribute('${MEDIA}'); v.setAttribute('${MEDIA}', '') }
  v.setAttribute('${FLOAT}', '')
  if (!v.hasAttribute('popover')) { v.setAttribute('popover', 'manual'); v.setAttribute('${OWN_POPOVER}', '') }
  if (!v.yarcKeepsOpen) {
    v.yarcKeepsOpen = true
    v.addEventListener('toggle', (e) => {
      if (e.newState !== 'closed') return
      requestAnimationFrame(() => {
        try { if (v.isConnected && v.hasAttribute('${FLOAT}') && !v.matches(':popover-open')) v.showPopover() } catch {}
      })
    })
  }
  try { if (!v.matches(':popover-open')) v.showPopover() } catch { return null }
  return { width: v.videoWidth, height: v.videoHeight }
})()`

export const LOWER = `(() => {${PLAYING_VIDEO}
  for (const v of recordings()) {
    if (!v.hasAttribute('${FLOAT}')) continue
    try { if (v.matches(':popover-open')) v.hidePopover() } catch {}
    if (v.hasAttribute('${OWN_POPOVER}')) { v.removeAttribute('popover'); v.removeAttribute('${OWN_POPOVER}') }
    v.removeAttribute('${FLOAT}')
  }
})()`

const control = (body: string): string => `(() => {${PLAYING_VIDEO}
  const m = marked() || playingMedia()
  if (!m) return null
  ${body}
})()`

export const TOGGLE = control('if (m.paused) void m.play().catch(() => {}); else m.pause()')
export const PAUSE = control('m.pause()')
export const UNMUTE = control('m.muted = false; if (!m.volume) m.volume = 1')
export const skipBy = (seconds: number): string => control(`m.currentTime = Math.max(0, Math.min(m.currentTime + (${Number(seconds) || 0}), m.duration || Infinity))`)
export const seekTo = (time: number): string => control(`m.currentTime = Math.max(0, Math.min(${Number(time) || 0}, m.duration || 0))`)
export const PROGRESS = control('return { time: m.currentTime, end: m.duration, muted: m.muted || !m.volume }')

const onClicked = (change: string): string => `(() => {${PLAYING_VIDEO}
  const search = (root) => {
    for (const element of root.querySelectorAll('*')) {
      const found = element.matches('[${CLICKED}]') ? element : element.shadowRoot && search(element.shadowRoot)
      if (found) return found
    }
  }
  const media = places.map(search).find((found) => found)
  if (media) { ${change} }
})()`

/** Marks the video or sound a menu opens on, because the pointer has gone to the menu by the time something is chosen. */
export const markClicked = (byKeyboard: boolean): string => `(() => {
  ${PLACES}
  const within = (root) => {
    const found = ${byKeyboard ? 'root.activeElement' : "[...root.querySelectorAll(':hover')].at(-1)"}
    return (found?.shadowRoot && within(found.shadowRoot)) || found
  }
  ${withEachMedia("media.removeAttribute('${CLICKED}')")}
  const clicked = within(places.at(-1))
  if (clicked?.matches('video, audio')) clicked.setAttribute('${CLICKED}', '')
})()`

export const CHANGES = {
  playOrPause: onClicked('if (media.paused) media.play().catch(() => {}); else media.pause()'),
  mute: onClicked('if (media.muted || !media.volume) { media.muted = false; media.volume ||= 1 } else media.muted = true'),
  loop: onClicked('media.loop = !media.loop'),
  controls: onClicked('media.controls = !media.controls'),
  pictureInPicture: onClicked('media.requestPictureInPicture().catch(() => {})'),
  /** Answers whether YARC's own player can take the video: not one inside a frame or a component of the page. */
  chooseForFloating: onClicked(`
    if (window !== top || !places.includes(media.getRootNode())) return false
    marked()?.removeAttribute('${MEDIA}')
    media.setAttribute('${MEDIA}', '')
    return Promise.resolve(document.fullscreenElement && document.exitFullscreen()).then(() => true)`)
}

const withEachMedia = (act: string): string => `(() => {
  ${PLACES}
  const lookIn = (root) => {
    for (const media of root.querySelectorAll('*')) {
      if (media.shadowRoot) lookIn(media.shadowRoot)
      if (media.matches('video, audio')) { ${act} }
    }
  }
  places.forEach(lookIn)
})()`

export const LEAVE_FULL_SCREEN = 'if (document.fullscreenElement) void document.exitFullscreen()'
export const LEAVE_PICTURE_IN_PICTURE = 'if (document.pictureInPictureElement) void document.exitPictureInPicture()'

// Each only once, or a site that answers a pause by playing again would never rest. Not while it still loads, or the site's play() fails.
// Not a live stream, such as a call: it would miss what comes meanwhile.
export const HOLD_MEDIA = withEachMedia(`
  if (media.paused || media.readyState < media.HAVE_FUTURE_DATA || media.srcObject || media.hasAttribute('${HELD}')) continue
  media.setAttribute('${HELD}', '')
  media.pause()`)

export const PLAY_HELD_MEDIA = withEachMedia(`
  if (!media.hasAttribute('${HELD}')) continue
  media.removeAttribute('${HELD}')
  media.play().catch(() => {})`)

const TEXT_MAX = 200
const ADDRESS_MAX = 2000
/** The card draws it 38 wide, twice that on a sharp screen. */
const ARTWORK_WIDTH = 76

/** What the site tells the system it plays, or null. The words are the site's own: cut to a length, and only ever shown as text. */
export const SONG = `(() => {
  const said = navigator.mediaSession?.metadata
  const words = (text) => text.slice(0, ${TEXT_MAX}).trim()
  if (!said || !words(said.title)) return null
  const width = ({ sizes }) => Number.parseInt(sizes) || 0
  const smallestFirst = [...said.artwork].sort((one, other) => width(one) - width(other))
  const picture = smallestFirst.find((image) => width(image) >= ${ARTWORK_WIDTH}) ?? smallestFirst.at(-1)
  return { title: words(said.title), artist: words(said.artist), artworkUrl: picture?.src.length <= ${ADDRESS_MAX} ? picture.src : '' }
})()`
