import { homedir } from 'node:os'
import { join } from 'node:path'
import { domainToASCII, pathToFileURL } from 'node:url'
import type { SearchEngine } from '../../shared/types'
import { searchUrl } from '../../shared/url.ts'
import { TOP_LEVEL_DOMAINS } from './top-level-domains.ts'

const SCHEME = /^(https?|file|about|chrome|chrome-extension|view-source|data|blob|mailto):/i
const FILE_ADDRESS = /^file:\/\/\//i
const LOCAL = /^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?(\/.*)?$/i
const SITE_NAME = /^(?:[\p{L}\p{M}\p{N}-]+\.)+(?<ending>\p{L}[\p{L}\p{M}\p{N}-]{1,62})(?<portOrPath>(?::\d+)?(?:[/?#]\S*)?)$/u
/** Reserved for private networks: RFC 6761, RFC 6762 appendix G and .internal. */
const PRIVATE_ENDINGS = new Set(['corp', 'home', 'internal', 'intranet', 'lan', 'local', 'localhost', 'private', 'test'])

const DRIVE_PATH = /^[a-z]:[\\/](?!\s)/i
const HOME_PATH = /^~[\\/]/
const SYSTEM_PATH = /^\/(applications|bin|boot|etc|home|lib|library|media|mnt|opt|private|root|run|sbin|srv|system|tmp|users|usr|var|volumes)\/./i
const NETWORK_FOLDER = /^\\\\[^\\\s]+(\\|$)/

/** Windows' Copy as Path and macOS' Copy as Pathname put quotes around it. */
const withoutQuotes = (text: string): string => text.trim().replace(/^["']|["']$/g, '')

function localPath(input: string): string | undefined {
  const path = withoutQuotes(input)
  if (HOME_PATH.test(path)) return join(homedir(), path.slice(2))
  return DRIVE_PATH.test(path) || SYSTEM_PATH.test(path) ? path : undefined
}

export const NETWORK_FOLDER_REFUSED = 'YARC doesn’t open network folders'
/** `\\server\share`: opening it makes Windows send the user's login to that server. */
export const isNetworkFolder = (input: string): boolean => NETWORK_FOLDER.test(withoutQuotes(input))

export function toUrl(input: string): string | undefined {
  const text = input.trim()
  const path = localPath(text)
  if (path) return pathToFileURL(path, { windows: !path.startsWith('/') }).href
  if (FILE_ADDRESS.test(text)) return text
  if (!text || /\s/.test(text)) return undefined
  if (SCHEME.test(text)) return text
  if (LOCAL.test(text)) return `http://${text}`
  const site = SITE_NAME.exec(text)?.groups
  if (!site) return undefined
  const ending = domainToASCII(site.ending)
  return site.portOrPath || TOP_LEVEL_DOMAINS.has(ending) || PRIVATE_ENDINGS.has(ending) ? `https://${text}` : undefined
}

export function unlikelyAddress(input: string): string | undefined {
  const text = input.trim()
  return SITE_NAME.test(text) && !toUrl(text) ? `https://${text}` : undefined
}

export function resolveInput(input: string, engine: SearchEngine): string | undefined {
  return isNetworkFolder(input) ? undefined : (toUrl(input) ?? searchUrl(input.trim(), engine))
}
