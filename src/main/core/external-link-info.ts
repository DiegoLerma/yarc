import { externalAppName } from '../../shared/permissions.ts'

/** Windows handlers used to run code (Follina), Chrome's denylist, network file systems a page could mount, and our own. */
const BLOCKED = new Set([
  'ms-msdt',
  'search-ms',
  'search',
  'ms-cxh',
  'ms-cxh-full',
  'ms-officecmd',
  'ms-appinstaller',
  'afp',
  'cifs',
  'data',
  'disk',
  'disks',
  'file',
  'hcp',
  'ie.http',
  'javascript',
  'livescript',
  'mhtml',
  'mocha',
  'ms-help',
  'ms-its',
  'nfs',
  'res',
  'shell',
  'smb',
  'vbscript',
  'view-source',
  'vnd.ms.radio',
  'wysiwyg',
  'yarc'
])

const VALID_SCHEME = /^[a-z][a-z0-9+.-]{0,31}$/

export function externalSchemeAllowed(scheme: string): boolean {
  return VALID_SCHEME.test(scheme) && !BLOCKED.has(scheme)
}

export interface ExternalLinkInfo {
  scheme: string
  app: string
  origin: string
  site: string
  canAlwaysAllow: boolean
  blocked: boolean
}

export function externalLinkInfo(url: string, pageUrl: string): ExternalLinkInfo {
  const scheme = (/^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1] ?? '').toLowerCase()
  const page = URL.parse(pageUrl)
  const web = !!(page && /^https?:$/.test(page.protocol))
  return {
    scheme,
    app: externalAppName(scheme),
    origin: web ? page.origin : '',
    site: web ? page.host : '',
    canAlwaysAllow: page?.protocol === 'https:',
    blocked: !externalSchemeAllowed(scheme)
  }
}
