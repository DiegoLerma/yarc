// A certificate Chromium can't verify is only accepted after the person chose Open Anyway on that page's card: for that site and that exact certificate, in that profile, until YARC quits.
import { app, type Session, type WebContents } from 'electron'

const refusedIn = new WeakMap<WebContents, string>()
const acceptedIn = new WeakMap<Session, Set<string>>()

const siteWithCertificate = (url: string, fingerprint: string): string => `${URL.parse(url)?.host ?? url} ${fingerprint}`

export function refuseCertificateErrors(): void {
  app.on('certificate-error', (event, wc, url, _error, certificate, callback, isMainFrame) => {
    const refused = siteWithCertificate(url, certificate.fingerprint)
    if (acceptedIn.get(wc.session)?.has(refused)) {
      event.preventDefault()
      return callback(true)
    }
    if (isMainFrame) refusedIn.set(wc, refused)
  })
}

export function openedDespiteCertificate(session: Session, url: string): boolean {
  const site = `${URL.parse(url)?.host ?? url} `
  return [...(acceptedIn.get(session) ?? [])].some((accepted) => accepted.startsWith(site))
}

export const refusedCertificateOf = (wc: WebContents): string | undefined => refusedIn.get(wc)

export function acceptRefusedCertificate(wc: WebContents, refused: string): boolean {
  if (refusedIn.get(wc) !== refused) return false
  acceptedIn.set(wc.session, (acceptedIn.get(wc.session) ?? new Set<string>()).add(refused))
  return true
}
