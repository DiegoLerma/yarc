import { nativeTheme } from 'electron'
import type { ReaderLight } from '../../shared/reader'
import { skyAndHorizon } from '../../shared/scene-colors'
import type { Browser } from '../browser'
import { lightReader, openReader, readerChange } from '../core/page-scripts'
import type { LiveTab } from '../core/tab'

function lightNow({ theme }: Browser): ReaderLight {
  const dark = theme.appearance ? theme.appearance === 'dark' : nativeTheme.shouldUseDarkColors
  const [sky, horizon] = skyAndHorizon(theme, dark)
  return { space: theme.color, sky, horizon, dark }
}

function followLight(browser: Browser, tab: LiveTab, shown: ReaderLight): void {
  browser.relightReader.set(tab, () => {
    const light = lightNow(browser)
    if (JSON.stringify(light) === JSON.stringify(shown)) return
    shown = light
    void lightReader(tab.wc, light).catch(() => {})
  })
}

/** Resolves once the reader is closed, or at once to what there is to say. */
export async function read(browser: Browser, tab: LiveTab): Promise<string | undefined> {
  const { readerTextSize: size, readerSans: sans, reduceMotion } = browser.state.settings
  const light = lightNow(browser)
  if (!(await openReader(tab.wc, { size, sans }, light, reduceMotion).catch(() => false))) return 'There’s no article on this page to read'
  tab.reader = 'open'
  followLight(browser, tab, light)
  browser.emitSoon()
  for (let look = await readerChange(tab.wc); look; look = await readerChange(tab.wc)) {
    void browser.dispatch({ type: 'settings', patch: { readerTextSize: look.size, readerSans: look.sans } })
  }
  tab.reader = 'offered'
  browser.emitSoon()
}
