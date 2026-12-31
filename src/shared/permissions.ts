export type PromptIcon = 'bell' | 'camera' | 'mic' | 'location' | 'clipboard' | 'screen' | 'device' | 'download' | 'folder'

export interface FileQuestion {
  name: string
  isDirectory: boolean
  fileAccessType: 'readable' | 'writable'
}

/** An extension that asks for more than it was installed with. */
export interface AskingExtension {
  name: string
  /** A data: URL. */
  icon?: string
  /** What it would be allowed to do, each as it reads after "This extension wants to:". */
  wants: string[]
}

export interface PermissionPrompt {
  id: string
  origin: string
  permission: string
  mediaTypes?: ('video' | 'audio')[]
  appearance?: 'light' | 'dark'
  extension?: AskingExtension
  file?: FileQuestion
  pageMustTryAgain?: boolean
  /** Where the arrow points, in px from the view's left edge; absent = a free-floating prompt without one. */
  arrowX?: number
}

/** Messages from the prompt view: it's ready, how tall it rendered, or the user's answer. */
export type PromptOp =
  | { kind: 'sync' }
  | { kind: 'size'; id: string; height: number }
  | { kind: 'answer'; id: string; answer: 'allow' | 'deny' | 'dismiss' }

/** `notNow` = refused, but the site may ask again; `quiet` = refused for a while after several Not Nows, until `until`. */
export interface SitePermissionRow {
  origin: string
  /** A key of PERMISSIONS. */
  key: string
  setting: 'allow' | 'block' | 'notNow' | 'quiet'
  until?: number
}

interface PromptText {
  icon: PromptIcon
  wants: string
}

export const SEVERAL_DOWNLOADS = 'several-downloads'

const PERMISSIONS: Record<string, PromptText & { label: string }> = {
  notifications: { label: 'Notifications', icon: 'bell', wants: 'send you notifications' },
  'media:video': { label: 'Camera', icon: 'camera', wants: 'access your camera' },
  'media:audio': { label: 'Microphone', icon: 'mic', wants: 'access your microphone' },
  geolocation: { label: 'Location', icon: 'location', wants: 'access your location' },
  'clipboard-read': { label: 'Clipboard', icon: 'clipboard', wants: 'see text and images copied to the clipboard' },
  'display-capture': { label: 'Screen sharing', icon: 'screen', wants: 'share your screen' },
  midi: { label: 'MIDI devices', icon: 'device', wants: 'use your MIDI devices' },
  midiSysex: { label: 'MIDI device control', icon: 'device', wants: 'control and reprogram your MIDI devices' },
  'idle-detection': { label: 'Idle detection', icon: 'device', wants: 'know when you’re actively using this device' },
  hid: { label: 'HID devices', icon: 'device', wants: 'connect to HID devices' },
  serial: { label: 'Serial ports', icon: 'device', wants: 'connect to serial ports' },
  usb: { label: 'USB devices', icon: 'device', wants: 'connect to USB devices' },
  'window-management': { label: 'Window management', icon: 'screen', wants: 'manage windows on all your displays' },
  [SEVERAL_DOWNLOADS]: { label: 'Several downloads', icon: 'download', wants: 'download several files' }
}

const EXTERNAL_APPS: Record<string, string> = {
  mailto: 'your email app',
  tel: 'your phone app',
  sms: 'your messages app',
  msteams: 'Microsoft Teams',
  zoommtg: 'Zoom',
  zoomus: 'Zoom',
  slack: 'Slack',
  spotify: 'Spotify',
  discord: 'Discord',
  vscode: 'Visual Studio Code',
  steam: 'Steam',
  figma: 'Figma',
  notion: 'Notion',
  webex: 'Webex',
  facetime: 'FaceTime',
  'ms-settings': 'Windows Settings'
}

const EXTERNAL_KEY = /^external:([a-z][a-z0-9+.-]{0,31})$/

const MAX_APP_SCHEME_LABEL = 48

export function externalAppName(scheme: string): string {
  if (Object.hasOwn(EXTERNAL_APPS, scheme)) return EXTERNAL_APPS[scheme]
  const label = scheme.length > MAX_APP_SCHEME_LABEL ? `${scheme.slice(0, MAX_APP_SCHEME_LABEL)}…` : scheme
  return `the ${label}: app`
}

export function externalPermissionKey(scheme: string): string {
  return `external:${scheme}`
}

export function externalSchemeOf(key: string): string | undefined {
  return EXTERNAL_KEY.exec(key)?.[1]
}

export const PERMISSION_KEYS = Object.keys(PERMISSIONS)

/** A page's or extension's origin; anything else (file:, data:, sandboxed frames) gets '' and is refused. */
export function permissionOrigin(url: string): string {
  const u = URL.parse(url)
  if (u?.protocol === 'http:' || u?.protocol === 'https:') return u.origin
  if (u?.protocol === 'chrome-extension:' && u.host) return `chrome-extension://${u.host}`
  return ''
}

export const PAGES_FROM_DISK = 'file://'

/** The site as people know it: "meet.google.com", "localhost:8765"; other origins as they are. */
export function siteName(origin: string): string {
  if (origin === PAGES_FROM_DISK) return 'this page'
  const u = URL.parse(origin)
  return u && /^https?:$/.test(u.protocol) && u.host ? u.host : origin
}

export function permissionLabel(key: string): string {
  const scheme = externalSchemeOf(key)
  if (scheme) return `Links to ${externalAppName(scheme)}`
  return Object.hasOwn(PERMISSIONS, key) ? PERMISSIONS[key].label : key
}

function wantsWithFile({ name, isDirectory, fileAccessType }: FileQuestion): string {
  if (fileAccessType === 'readable') return `see the files in “${name}”`
  return `save changes ${isDirectory ? 'in' : 'to'} “${name}”`
}

export function promptText(permission: string, mediaTypes?: ('video' | 'audio')[], file?: FileQuestion): PromptText {
  if (file) return { icon: 'folder', wants: wantsWithFile(file) }
  if (permission === 'media') {
    const camera = !mediaTypes?.length || mediaTypes.includes('video')
    const mic = !mediaTypes?.length || mediaTypes.includes('audio')
    if (camera && mic) return { icon: 'camera', wants: 'access your camera and microphone' }
    return promptText(camera ? 'media:video' : 'media:audio')
  }
  const { icon, wants } = PERMISSIONS[permission] ?? { icon: 'device', wants: `use ${permission}` }
  return { icon, wants }
}
