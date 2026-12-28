import type { Session } from 'electron'
import { originOf } from '../../shared/url.ts'

const ARTWORK_MAX_BYTES = 64_000

/** A song's picture, from an address the page chose. Without cookies or a referrer, so its host learns no more than from a picture on the page itself. */
export async function songArtwork(session: Session, url: string, pageUrl: string): Promise<string | undefined> {
  // A page needs permission to reach devices on the network around this computer, and those seldom have a certificate.
  if (!url.startsWith('https:') && !(url.startsWith('http:') && originOf(url) === originOf(pageUrl))) return undefined
  const seenEnough = new AbortController()
  try {
    const answer = await session.fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal: AbortSignal.any([seenEnough.signal, AbortSignal.timeout(10_000)]) })
    const type = answer.headers.get('content-type')?.split(';')[0].trim() ?? ''
    if (!answer.ok || !answer.body || !/^image\/[\w.+-]+$/i.test(type)) return undefined
    const parts: Uint8Array[] = []
    let size = 0
    for await (const part of answer.body) {
      size += part.length
      if (size > ARTWORK_MAX_BYTES) return undefined
      parts.push(part)
    }
    return `data:${type};base64,${Buffer.concat(parts).toString('base64')}`
  } catch {
    return undefined
  } finally {
    seenEnough.abort()
  }
}
