import { hostOf } from './url.ts'

export type PageProblemKind = 'offline' | 'not-found' | 'unreachable' | 'certificate' | 'redirects' | 'crashed' | 'failed'

/** Why a tab's page isn't showing. `code` is Chromium's name for it (ERR_CONNECTION_REFUSED), for a bug report. */
export interface PageProblem {
  kind: PageProblemKind
  host: string
  code?: string
  /** Which site and certificate were refused, so Open Anyway accepts what its card showed and nothing that failed since. */
  refusedCertificate?: string
}

/** Chromium's net error codes (net/base/net_error_list.h). */
const ABORTED = -3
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
  [-324]: 'unreachable'
}
const isCertificateError = (errorCode: number): boolean => errorCode <= -200 && errorCode > -300

/** Nothing for a load the user or the page itself stopped: a click on another link, Stop, a download. */
export function problemOfFailedLoad(errorCode: number, errorDescription: string, url: string): PageProblem | undefined {
  if (errorCode === ABORTED) return undefined
  return { kind: isCertificateError(errorCode) ? 'certificate' : (KINDS[errorCode] ?? 'failed'), host: hostOf(url), code: errorDescription || undefined }
}

export function problemText({ kind, host }: PageProblem): { title: string; advice: string; action: string; openAnyway?: string } {
  const site = host || 'the site'
  const tryAgain = 'Try Again'
  switch (kind) {
    case 'offline':
      return { title: 'You’re offline', advice: 'Connect to the internet, then try again.', action: tryAgain }
    case 'not-found':
      return { title: `Can’t find ${site}`, advice: 'Check the address for a typo.', action: tryAgain }
    case 'unreachable':
      return { title: `Can’t reach ${site}`, advice: 'The site may be down, or the connection to it was interrupted.', action: tryAgain }
    case 'certificate':
      return { title: `${site} isn’t safe to open`, advice: 'Its security certificate isn’t valid, so someone could be reading along. Open it anyway only if you know why, like a device on your own network.', action: tryAgain, openAnyway: 'Open Anyway' }
    case 'redirects':
      return { title: `${site} sent the page in circles`, advice: 'It redirected too many times. Clearing the site’s cookies may fix it.', action: tryAgain }
    case 'crashed':
      return { title: 'This page stopped working', advice: 'Reload it to start again.', action: 'Reload' }
    case 'failed':
      return { title: 'This page didn’t load', advice: 'Try again in a moment.', action: tryAgain }
  }
}
