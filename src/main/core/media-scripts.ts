const HELD = 'data-yarc-held'

const withEachMedia = (act: string): string => `(() => {
  const lookIn = (root) => {
    for (const media of root.querySelectorAll('*')) {
      if (media.shadowRoot) lookIn(media.shadowRoot)
      if (media.matches('video, audio')) { ${act} }
    }
  }
  lookIn(document)
})()`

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
