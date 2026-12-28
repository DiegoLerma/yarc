import { clipboard, type ContextMenuParams, type MenuItemConstructorOptions } from 'electron'
import type { Browser } from '../browser'
import { changeClickedMedia, markClickedMedia } from '../core/page-scripts'
import type { LiveTab } from '../core/tab'

const SAVABLE = /^(https?|file|data):/i

export function mediaMenuItems(browser: Browser, tab: LiveTab, { frame, mediaType, mediaFlags: media, srcURL, menuSourceType }: ContextMenuParams): MenuItemConstructorOptions[] {
  if (!frame) return []
  const window = browser.cur
  const kind = mediaType === 'video' ? 'Video' : 'Audio'
  const clickedIn = tab.reader === 'open' ? tab.wc : frame
  void markClickedMedia(clickedIn, menuSourceType === 'keyboard')
  const change = (what: Parameters<typeof changeClickedMedia>[1]) => () => changeClickedMedia(clickedIn, what)
  const pictureInPicture = async () => {
    if (tab.host === browser && (await changeClickedMedia(clickedIn, 'chooseForFloating'))) browser.resumeIn(window, () => browser.media.floatFromPage(tab))
    else await changeClickedMedia(clickedIn, 'pictureInPicture')
  }
  const items: (MenuItemConstructorOptions | false)[] = [
    !media.inError && { label: media.isPaused ? 'Play' : 'Pause', click: change('playOrPause') },
    media.hasAudio && { label: media.isMuted ? 'Unmute' : 'Mute', click: change('mute') },
    media.canLoop && { label: 'Loop', type: 'checkbox', checked: media.isLooping, click: change('loop') },
    media.canToggleControls && { label: 'Show Controls', type: 'checkbox', checked: media.isControlsVisible, click: change('controls') },
    { type: 'separator' },
    media.canShowPictureInPicture && { label: 'Picture in Picture', click: pictureInPicture },
    { type: 'separator' },
    media.canSave && SAVABLE.test(srcURL) && { label: `Save ${kind} As…`, click: () => browser.downloads.saveAs(tab.wc, srcURL) },
    SAVABLE.test(srcURL) && { label: `Copy ${kind} Address`, click: () => clipboard.writeText(srcURL) }
  ]
  return items.filter((item) => item !== false)
}
