import { hostOf } from './url.ts'

export type PageProblemKind = 'offline' | 'not-found' | 'unreachable' | 'no-https' | 'certificate' | 'redirects' | 'crashed' | 'unresponsive' | 'missing' | 'site-error' | 'withheld' | 'failed'

/** Why a tab's page isn't showing. `code` is Chromium's name for it (ERR_CONNECTION_REFUSED) or the site's (HTTP 500), for a bug report. */
export interface PageProblem {
  kind: PageProblemKind
  host: string
  code?: string
  /** When it failed because the connection was gone, not the site: such a page loads again by itself once it is back. */
  connectionLostAt?: number
  /** Which site and certificate were refused, so Open Anyway accepts what its card showed and nothing that failed since. */
  refusedCertificate?: string
}

/** What a card's button does. Each is an action of the same name, too. */
export type ProblemStep = 'reload' | 'back' | 'close' | 'waitForPage' | 'openDespiteCertificate' | 'openWithoutHttps'

export interface ProblemText {
  title: string
  advice: string
  /** The first is the one to press. */
  buttons: { label: string; step: ProblemStep }[]
}

/** Chromium's net error codes (net/base/net_error_list.h). */
const ABORTED = -3
/** No connection, another network, and a computer that went to sleep. */
const CONNECTION_LOST = [-106, -21, -331]
/** How a site that only speaks http answers https: nothing on that port, or something that isn't encryption. */
const WITHOUT_HTTPS = [-7, -100, -101, -102, -107, -113, -118, -324]
const KINDS: Record<number, PageProblemKind> = {
  [-106]: 'offline',
  [-105]: 'not-found',
  [-137]: 'not-found',
  [-300]: 'not-found',
  [-310]: 'redirects',
  [-7]: 'unreachable',
  [-15]: 'unreachable',
  [-21]: 'unreachable',
  [-100]: 'unreachable',
  [-101]: 'unreachable',
  [-102]: 'unreachable',
  [-104]: 'unreachable',
  [-109]: 'unreachable',
  [-118]: 'unreachable',
  [-130]: 'unreachable',
  [-324]: 'unreachable',
  [-331]: 'unreachable'
}
const isCertificateError = (errorCode: number): boolean => errorCode <= -200 && errorCode > -300

/** Nothing for a load the user or the page itself stopped: a click on another link, Stop, a download. `before` is what the tab said until now; `addedHttps`: the address was typed without a scheme. */
export function problemOfFailedLoad(errorCode: number, errorDescription: string, url: string, before?: PageProblem, addedHttps = false): PageProblem | undefined {
  if (errorCode === ABORTED) return undefined
  const kind = isCertificateError(errorCode) ? 'certificate' : addedHttps && WITHOUT_HTTPS.includes(errorCode) ? 'no-https' : (KINDS[errorCode] ?? 'failed')
  const host = hostOf(url)
  // In the first seconds of a new connection names often don't resolve yet.
  const namesNotBackYet = kind === 'not-found' && before?.host === host && !!before.connectionLostAt
  const connectionLostAt = CONNECTION_LOST.includes(errorCode) || namesNotBackYet ? Date.now() : undefined
  return { kind, host, code: errorDescription || undefined, connectionLostAt }
}

/** For an answer of `status` 400 or more that came without a page. */
export function emptyAnswerProblem(status: number, url: string): PageProblem {
  const kind = status >= 500 ? 'site-error' : status === 404 || status === 410 ? 'missing' : 'withheld'
  return { kind, host: hostOf(url), code: `HTTP ${status}` }
}

export function problemText({ kind, host, refusedCertificate }: PageProblem, canGoBack = false): ProblemText {
  const site = host || 'the site'
  const tryAgain: ProblemText['buttons'] = [{ label: 'Try Again', step: 'reload' }]
  switch (kind) {
    case 'offline':
      return { title: 'You’re offline', advice: 'The page loads by itself once you’re back online.', buttons: tryAgain }
    case 'not-found':
      return { title: `Can’t find ${site}`, advice: 'Check the address for a typo.', buttons: tryAgain }
    case 'unreachable':
      return { title: `Can’t reach ${site}`, advice: 'The site may be down, or the connection to it was interrupted.', buttons: tryAgain }
    case 'no-https':
      return {
        title: `Can’t open ${site} privately`,
        advice: 'It may be down, or it may not offer a private connection. Without one, others on the network can read and change what you see and type.',
        buttons: [...tryAgain, { label: 'Open Without Encryption', step: 'openWithoutHttps' }]
      }
    case 'certificate':
      return {
        title: `${site} isn’t safe to open`,
        advice: 'Its security certificate isn’t valid, so someone could be reading along. Open it anyway only if you know why, like a device on your own network.',
        buttons: [
          canGoBack ? { label: 'Go Back', step: 'back' } : { label: 'Close Tab', step: 'close' },
          ...(refusedCertificate ? [{ label: 'Open Anyway', step: 'openDespiteCertificate' } as const] : [])
        ]
      }
    case 'redirects':
      return { title: `${site} sent the page in circles`, advice: 'It redirected too many times. Clearing the site’s cookies may fix it.', buttons: tryAgain }
    case 'crashed':
      return { title: 'This page stopped working', advice: 'Reload it to start again.', buttons: [{ label: 'Reload', step: 'reload' }] }
    case 'unresponsive':
      return {
        title: `${host || 'This page'} isn’t responding`,
        advice: 'Wait for it, or reload it. Anything you typed on the page may be lost.',
        buttons: [
          { label: 'Reload', step: 'reload' },
          { label: 'Wait', step: 'waitForPage' }
        ]
      }
    case 'missing':
      return { title: 'This page isn’t there', advice: `${site} has nothing at this address. It may be old or mistyped.`, buttons: tryAgain }
    case 'site-error':
      return { title: 'The site has a problem', advice: `${site} answered with an error. Try again in a moment.`, buttons: tryAgain }
    case 'withheld':
      return { title: 'The site didn’t send this page', advice: `${site} answered with an error instead.`, buttons: tryAgain }
    case 'failed':
      return { title: 'This page didn’t load', advice: 'Try again in a moment.', buttons: tryAgain }
  }
}
