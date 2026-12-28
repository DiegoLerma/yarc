import { isIPv4 } from 'node:net'

/** Kept for private networks, so no public site can have one: RFC 6761, RFC 6762 appendix G and .internal. */
export const PRIVATE_ENDINGS = new Set(['corp', 'home', 'internal', 'intranet', 'lan', 'local', 'localhost', 'private'])

/** This computer, or an address or .local name on the local network. */
export function isLocalHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '')
  return (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host === '::1' ||
    (isIPv4(host) && /^(127\.|10\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) ||
    /^f[cd][0-9a-f]{2}:/i.test(host)
  )
}
