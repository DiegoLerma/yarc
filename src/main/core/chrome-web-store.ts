import type { Session, WebContents } from 'electron'
import { CHROME_WEB_STORE_ORIGIN, directChromeWebStoreUrl, originOf } from '../../shared/url'

/** Google shows its "Switch to Chrome" banner (VE 276336) and header callout to every non-Google Chromium since Chrome 142, even when extensions install normally. */
const HIDE_NAGS_CSS =
  '[jscontroller="o2G9me"]:has([jslog^="276336;"]), header > [aria-labelledby="promo-header"], header div:has(> iframe[name="callout"]) { display: none !important; }'

/** Incognito sessions load no extensions, so the store's warning is accurate there and stays visible. */
export function wireChromeWebStoreTab(wc: WebContents, session: Session, load: (url: string) => void): void {
  wc.on('dom-ready', () => {
    if (!session.isPersistent() || originOf(wc.getURL()) !== CHROME_WEB_STORE_ORIGIN) return
    void wc.insertCSS(HIDE_NAGS_CSS, { cssOrigin: 'user' }).catch(() => {})
  })
  wc.on('will-redirect', (details) => {
    if (!details.isMainFrame) return
    const directStoreUrl = directChromeWebStoreUrl(details.url)
    if (!directStoreUrl) return
    details.preventDefault()
    load(directStoreUrl)
  })
}
