import { domainToUnicode } from 'node:url'
import { getDomain } from 'tldts-experimental'
import type { ShownSite } from '../../shared/types.ts'
import { isLocalHost, PRIVATE_ENDINGS } from './local-host.ts'

/** At the size of the address field ł, ç, ż, í and ĺ pass for plain letters, and so do letters of other scripts. */
const DISTINCT_LETTERS = 'àáâãäåāăæćĉčèéêëēĕěĝğñńňòóôõöōŏőøœŕřśŝšßùúûüũūŭůűŵýÿŷźž'
const READABLE_LABEL = new RegExp(`^[a-z\\d\\-${DISTINCT_LETTERS}]+$`)

function withAccents(host: string): string {
  if (!host.includes('xn--')) return host
  return host
    .split('.')
    .map((label) => {
      const readable = domainToUnicode(label)
      return READABLE_LABEL.test(readable) ? readable : label
    })
    .join('.')
}

/** What somebody registered: the part of a host its cookies can be shared under. */
export const registeredName = (host: string): string => getDomain(host, { allowPrivateDomains: true }) ?? host

/** Nothing for a page that isn't on the web. On a shared host like github.io, the owner is the name someone registered there. */
export function shownSite(address: string): ShownSite | undefined {
  const url = URL.parse(address)
  if (url?.protocol !== 'https:' && url?.protocol !== 'http:') return undefined
  const host = url.hostname.replace(/\.$/, '')
  const owner = registeredName(host)
  const before = host.slice(0, host.length - owner.length)
  return { before: before === 'www.' ? '' : withAccents(before), owner: withAccents(owner) + (url.port && `:${url.port}`) }
}

/** A name without a dot, or with an ending no public site has. */
const isPrivateName = (host: string): boolean => /^[^.:]+$|\.home\.arpa$/.test(host) || PRIVATE_ENDINGS.has(host.slice(host.lastIndexOf('.') + 1))

/** Without encryption, and further than this computer or the network it is on. */
export function isNotSecure(address: string): boolean {
  if (!/^http:/i.test(address)) return false
  const url = URL.parse(address)
  return !!url && !isLocalHost(url.hostname) && !isPrivateName(url.hostname)
}
