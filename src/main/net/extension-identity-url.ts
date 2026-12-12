const DEFAULT_NON_INTERACTIVE_TIMEOUT_MS = 10_000
const MAX_NON_INTERACTIVE_TIMEOUT_MS = 30_000
const MIN_NON_INTERACTIVE_TIMEOUT_MS = 1_000

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

export function isAllowedAuthUrl(rawUrl: string): boolean {
  const parsed = URL.parse(rawUrl)
  if (!parsed) return false
  if (parsed.protocol === 'https:') return true
  return parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname)
}

export function isAuthRedirectMatch(rawUrl: string, extensionId: string): boolean {
  const parsed = URL.parse(rawUrl)
  if (!parsed) return false
  return parsed.protocol === 'https:' && parsed.hostname === `${extensionId}.chromiumapp.org` && parsed.port === ''
}

export function clampNonInteractiveTimeout(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_NON_INTERACTIVE_TIMEOUT_MS
  return Math.max(MIN_NON_INTERACTIVE_TIMEOUT_MS, Math.min(MAX_NON_INTERACTIVE_TIMEOUT_MS, Math.round(value)))
}
