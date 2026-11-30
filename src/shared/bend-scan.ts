export interface ScriptFinding {
  what: string
  hosts?: string[]
}

const MOST_HOSTS = 5

const CHECKS: { what: string; pattern: RegExp }[] = [
  { what: 'Can send what it reads to other sites', pattern: /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|RTCPeerConnection)\b|\bimport\s*\(|\.(src|href|action)\s*=[^=]|setAttribute\(\s*['"`](src|href|action)['"`]/ },
  { what: 'Can read what you type', pattern: /['"`](key(down|up|press)|input|beforeinput|change|submit|paste)['"`]|\.on(key(down|up|press)|input|change|submit|paste)\b|\.value\b|\bFormData\b|password/i },
  { what: 'Reads the site’s cookies or saved data', pattern: /document\.cookie|\b(local|session)Storage\b|\bindexedDB\b/ },
  { what: 'Uses your clipboard', pattern: /navigator\.clipboard|execCommand\(\s*['"`](copy|cut|paste)['"`]/ },
  { what: 'Can take you to another page', pattern: /\blocation\s*(\.href\s*)?=[^=]|location\.(assign|replace)\s*\(|window\.open\s*\(|\.submit\s*\(/ },
  { what: 'Runs code it builds or fetches, so no one can read it beforehand', pattern: /\beval\s*\(|\bnew\s+Function\b|set(Timeout|Interval)\s*\(\s*['"`]|createElement\(\s*['"`]script|\batob\s*\(|String\.fromCharCode|(\\x[0-9a-f]{2}){8}|(\\u[0-9a-f]{4}){8}/i }
]

const hostOf = (authority: string): string => authority.slice(authority.lastIndexOf('@') + 1).toLowerCase()
const hostsNamed = (code: string): string[] => [...new Set([...code.matchAll(/(?:https?|wss?):\/\/([^\s/?#'"`\\]+)/gi)].map((match) => hostOf(match[1])).filter(Boolean))]

// A quick read, not a proof: a script can hide what it does from any scan.
export function scanScript(code: string): ScriptFinding[] {
  const hosts = hostsNamed(code)
  return CHECKS.flatMap(({ what, pattern }) => {
    if (!pattern.test(code)) return []
    const named = pattern === CHECKS[0].pattern && hosts.length ? { hosts: hosts.slice(0, MOST_HOSTS) } : {}
    return [{ what, ...named }]
  })
}
