import { existsSync, readdirSync } from 'node:fs'
import { access, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'

// Desktop launches (macOS Finder, Linux launchers, Windows shortcuts) often inherit a stripped PATH.
export function extendedPath(
  basePath = process.env.PATH ?? '',
  home = homedir(),
  platform = process.platform,
  localAppData = process.env.LOCALAPPDATA
): string {
  const sep = platform === 'win32' ? ';' : ':'
  const isAbs = platform === 'win32' ? win32.isAbsolute : posix.isAbsolute
  const dirs = basePath
    .split(sep)
    .filter((entry) => !!entry && entry !== '.' && entry !== './' && isAbs(entry))
  const add = (dir: string): void => {
    if (dir && !dirs.includes(dir) && existsSync(dir)) dirs.push(dir)
  }
  if (platform === 'win32') {
    if (localAppData) {
      add(join(localAppData, 'Programs', 'claude'))
      add(join(localAppData, 'Programs', 'codex'))
      add(join(localAppData, 'Microsoft', 'WinGet', 'Links'))
    }
    add(join(home, '.local', 'bin'))
  } else {
    add(join(home, '.local', 'bin'))
    add('/opt/homebrew/bin')
    add('/usr/local/bin')
    add(join(home, '.volta', 'bin'))
    add(join(home, '.asdf', 'shims'))
    add(join(home, '.bun', 'bin'))
    const nvmDir = join(home, '.nvm', 'versions', 'node')
    if (existsSync(nvmDir)) {
      try {
        for (const version of readdirSync(nvmDir).sort().reverse()) add(join(nvmDir, version, 'bin'))
      } catch {
        // An unreadable nvm folder must not block the remaining PATH locations.
      }
    }
  }
  return dirs.join(sep)
}

export async function extendedPathAsync(
  basePath = process.env.PATH ?? '',
  home = homedir(),
  platform = process.platform,
  localAppData = process.env.LOCALAPPDATA
): Promise<string> {
  const sep = platform === 'win32' ? ';' : ':'
  const isAbs = platform === 'win32' ? win32.isAbsolute : posix.isAbsolute
  const dirs = basePath
    .split(sep)
    .filter((entry) => !!entry && entry !== '.' && entry !== './' && isAbs(entry))
  const candidates: string[] =
    platform === 'win32'
      ? [
          ...(localAppData
            ? [join(localAppData, 'Programs', 'claude'), join(localAppData, 'Programs', 'codex'), join(localAppData, 'Microsoft', 'WinGet', 'Links')]
            : []),
          join(home, '.local', 'bin')
        ]
      : [
          join(home, '.local', 'bin'),
          '/opt/homebrew/bin',
          '/usr/local/bin',
          join(home, '.volta', 'bin'),
          join(home, '.asdf', 'shims'),
          join(home, '.bun', 'bin')
        ]
  if (platform !== 'win32') {
    const nvmDir = join(home, '.nvm', 'versions', 'node')
    try {
      const versions = (await readdir(nvmDir)).sort().reverse()
      for (const version of versions) candidates.push(join(nvmDir, version, 'bin'))
    } catch {}
  }
  const checks = await Promise.all(
    candidates.map(async (dir) => {
      if (!dir || dirs.includes(dir)) return undefined
      try {
        await access(dir)
        return dir
      } catch {
        return undefined
      }
    })
  )
  for (const dir of checks) if (dir && !dirs.includes(dir)) dirs.push(dir)
  return dirs.join(sep)
}

const OS_ENV_ALLOWLIST = new Set([
  'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TMP', 'TEMP',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TERM', 'NO_COLOR', 'COLORTERM',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS'
])

const NETWORK_ENV_ALLOWLIST = new Set([
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'REQUESTS_CA_BUNDLE'
])

const WINDOWS_ENV_ALLOWLIST = new Set([
  'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA',
  'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'NUMBER_OF_PROCESSORS', 'OS', 'PROCESSOR_ARCHITECTURE'
])

const CLAUDE_ENV_ALLOWLIST = new Set([
  'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_PROFILE', 'ANTHROPIC_FEDERATION_RULE_ID', 'ANTHROPIC_ORGANIZATION_ID', 'ANTHROPIC_IDENTITY_TOKEN_FILE',
  'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL',
  'CLAUDE_CODE_USE_GATEWAY', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_SKIP_BEDROCK_AUTH', 'CLAUDE_CODE_SKIP_MANTLE_AUTH', 'CLAUDE_CODE_SKIP_ANTHROPIC_AWS_AUTH',
  'CLAUDE_CODE_SKIP_VERTEX_AUTH', 'CLAUDE_CODE_SKIP_ANTHROPIC_GOOGLE_CLOUD_AUTH', 'CLAUDE_CODE_SKIP_FOUNDRY_AUTH'
])

const AWS_COMMON_ENV_ALLOWLIST = new Set([
  'AWS_REGION', 'AWS_DEFAULT_REGION', 'AWS_PROFILE', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN',
  'AWS_CONFIG_FILE', 'AWS_SHARED_CREDENTIALS_FILE',
  'AWS_WEB_IDENTITY_TOKEN_FILE', 'AWS_ROLE_ARN', 'AWS_ROLE_SESSION_NAME',
  'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI', 'AWS_CONTAINER_CREDENTIALS_FULL_URI', 'AWS_CONTAINER_AUTHORIZATION_TOKEN'
])

const BEDROCK_ENV_ALLOWLIST = new Set([
  'AWS_BEARER_TOKEN_BEDROCK',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'ANTHROPIC_BEDROCK_REGION_PREFIX',
  'ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION'
])

const MANTLE_ENV_ALLOWLIST = new Set(['ANTHROPIC_BEDROCK_MANTLE_BASE_URL'])

const ANTHROPIC_AWS_ENV_ALLOWLIST = new Set([
  'ANTHROPIC_AWS_API_KEY',
  'ANTHROPIC_AWS_BASE_URL',
  'ANTHROPIC_AWS_WORKSPACE_ID'
])

const GCP_COMMON_ENV_ALLOWLIST = new Set(['CLOUD_ML_REGION', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT'])

const VERTEX_ENV_ALLOWLIST = new Set(['ANTHROPIC_VERTEX_PROJECT_ID', 'ANTHROPIC_VERTEX_BASE_URL'])

const ANTHROPIC_GCP_ENV_ALLOWLIST = new Set([
  'ANTHROPIC_GOOGLE_CLOUD_BASE_URL',
  'ANTHROPIC_GOOGLE_CLOUD_LOCATION',
  'ANTHROPIC_GOOGLE_CLOUD_PROJECT',
  'ANTHROPIC_GOOGLE_CLOUD_WORKSPACE_ID'
])

const FOUNDRY_ENV_ALLOWLIST = new Set([
  'ANTHROPIC_FOUNDRY_API_KEY', 'ANTHROPIC_FOUNDRY_AUTH_TOKEN', 'ANTHROPIC_FOUNDRY_RESOURCE', 'ANTHROPIC_FOUNDRY_BASE_URL',
  'AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_FEDERATED_TOKEN_FILE', 'AZURE_AUTHORITY_HOST', 'AZURE_CONFIG_DIR'
])

const CODEX_ENV_ALLOWLIST = new Set([
  'CODEX_HOME', 'CODEX_API_KEY', 'CODEX_SQLITE_HOME', 'CODEX_CA_CERTIFICATE',
  'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_ORG_ID', 'OPENAI_ORGANIZATION', 'OPENAI_PROJECT', 'OPENAI_PROJECT_ID',
  'AZURE_OPENAI_ENDPOINT'
])

const AZURE_OPENAI_ENV_ALLOWLIST = new Set(['AZURE_OPENAI_API_KEY', 'AZURE_OPENAI_API_VERSION'])

const LOOPBACK_NO_PROXY = ['127.0.0.1', 'localhost', '::1'] as const

function normalizeEnvEntries(baseEnv: NodeJS.ProcessEnv, platform: NodeJS.Platform): [string, string][] {
  const defined = Object.entries(baseEnv).filter((entry): entry is [string, string] => entry[1] !== undefined)
  if (platform !== 'win32') return defined
  // Match Node's Windows child_process precedence (lexicographical key order, first key per case-folded name).
  defined.sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))
  const seen = new Set<string>()
  const unique: [string, string][] = []
  for (const entry of defined) {
    const upper = entry[0].toUpperCase()
    if (seen.has(upper)) continue
    seen.add(upper)
    unique.push(entry)
  }
  return unique
}

const isTruthyEnv = (value: string | undefined): boolean => value !== undefined && /^(?:1|true|yes|on)$/i.test(value.trim())

function mergeNoProxy(values: (string | undefined)[]): string {
  const entries: string[] = []
  const seen = new Set<string>()
  for (const raw of values) {
    if (!raw) continue
    for (const part of raw.split(',')) {
      const trimmed = part.trim()
      if (!trimmed) continue
      const lower = trimmed.toLowerCase()
      if (seen.has(lower)) continue
      seen.add(lower)
      entries.push(trimmed)
    }
  }
  // `*` already disables proxying for every host including loopback; appending addresses breaks wildcard parsing in some HTTP clients.
  if (seen.has('*')) return '*'
  for (const host of LOOPBACK_NO_PROXY) {
    if (!seen.has(host)) {
      seen.add(host)
      entries.push(host)
    }
  }
  return entries.join(',')
}

// Pre-flight `--help` and `features list` inspection needs no credentials or proxy settings (Codex keeps `CODEX_HOME` so custom config dirs are honored).
export function cliHelpEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  pathValue?: string,
  platform = process.platform,
  provider?: 'claude' | 'codex'
): NodeJS.ProcessEnv {
  const entries = normalizeEnvEntries(baseEnv, platform)
  const lookup = new Map<string, string>(entries.map(([key, value]) => [platform === 'win32' ? key.toUpperCase() : key, value]))
  const resolvedPath = pathValue ?? extendedPath(lookup.get('PATH') ?? '', homedir(), platform)
  const out: NodeJS.ProcessEnv = {}
  for (const [key, value] of entries) {
    const upper = key.toUpperCase()
    if (upper === 'PATH') continue
    const allowCodexHome = provider === 'codex' && (platform === 'win32' ? upper === 'CODEX_HOME' : key === 'CODEX_HOME')
    if (allowCodexHome) {
      out.CODEX_HOME = value
      continue
    }
    if (platform === 'win32') {
      if (OS_ENV_ALLOWLIST.has(upper) || WINDOWS_ENV_ALLOWLIST.has(upper)) out[key] = value
    } else if (OS_ENV_ALLOWLIST.has(key)) {
      out[key] = value
    }
  }
  out.PATH = resolvedPath
  return out
}

// Child CLIs get an allowlisted environment so unrelated secrets and loader overrides never cross processes.
export function claudeChildEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  pathValue?: string,
  platform = process.platform
): NodeJS.ProcessEnv {
  const entries = normalizeEnvEntries(baseEnv, platform)
  const lookup = new Map<string, string>(entries.map(([key, value]) => [platform === 'win32' ? key.toUpperCase() : key, value]))
  const useBedrock = isTruthyEnv(lookup.get('CLAUDE_CODE_USE_BEDROCK'))
  const useMantle = isTruthyEnv(lookup.get('CLAUDE_CODE_USE_MANTLE'))
  const useAnthropicAws = isTruthyEnv(lookup.get('CLAUDE_CODE_USE_ANTHROPIC_AWS'))
  const useAws = useBedrock || useMantle || useAnthropicAws
  const useVertex = isTruthyEnv(lookup.get('CLAUDE_CODE_USE_VERTEX'))
  const useAnthropicGcp = isTruthyEnv(lookup.get('CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD'))
  const useGcp = useVertex || useAnthropicGcp
  const useFoundry = isTruthyEnv(lookup.get('CLAUDE_CODE_USE_FOUNDRY'))
  const resolvedPath = pathValue ?? extendedPath(lookup.get('PATH') ?? '', homedir(), platform)
  const out: NodeJS.ProcessEnv = {}

  for (const [key, value] of entries) {
    const upper = key.toUpperCase()
    if (upper === 'PATH' || upper === 'NO_PROXY') continue
    const matchKey = platform === 'win32' ? upper : key
    const allowedCommon =
      platform === 'win32'
        ? OS_ENV_ALLOWLIST.has(upper) || NETWORK_ENV_ALLOWLIST.has(upper) || WINDOWS_ENV_ALLOWLIST.has(upper)
        : OS_ENV_ALLOWLIST.has(key) || NETWORK_ENV_ALLOWLIST.has(key)
    const allowedClaude = CLAUDE_ENV_ALLOWLIST.has(matchKey) || /^ANTHROPIC_DEFAULT_[A-Z0-9_]+_MODEL$/.test(matchKey)
    const allowedCloud =
      (useAws && AWS_COMMON_ENV_ALLOWLIST.has(matchKey)) ||
      (useBedrock && BEDROCK_ENV_ALLOWLIST.has(matchKey)) ||
      (useMantle && MANTLE_ENV_ALLOWLIST.has(matchKey)) ||
      (useAnthropicAws && ANTHROPIC_AWS_ENV_ALLOWLIST.has(matchKey)) ||
      (useGcp && GCP_COMMON_ENV_ALLOWLIST.has(matchKey)) ||
      (useVertex && (VERTEX_ENV_ALLOWLIST.has(matchKey) || /^VERTEX_REGION_[A-Z0-9_]+$/.test(matchKey))) ||
      (useAnthropicGcp && ANTHROPIC_GCP_ENV_ALLOWLIST.has(matchKey)) ||
      (useFoundry && FOUNDRY_ENV_ALLOWLIST.has(matchKey))
    if (allowedCommon || allowedClaude || allowedCloud) out[key] = value
  }

  // Always bypass proxies for loopback so YARC's local MCP bearer token can never be forwarded to an HTTP proxy.
  const noProxy = mergeNoProxy(platform === 'win32' ? [lookup.get('NO_PROXY')] : [lookup.get('no_proxy'), lookup.get('NO_PROXY')])
  out.NO_PROXY = noProxy
  if (platform !== 'win32') out.no_proxy = noProxy
  out.PATH = resolvedPath
  return out
}

// Codex child processes receive only OS basics, proxy/TLS settings, loopback proxy exclusions, and Codex/OpenAI auth variables.
export function codexChildEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  pathValue?: string,
  platform = process.platform
): NodeJS.ProcessEnv {
  const entries = normalizeEnvEntries(baseEnv, platform)
  const lookup = new Map<string, string>(entries.map(([key, value]) => [platform === 'win32' ? key.toUpperCase() : key, value]))
  const useAzureOpenAi = !!(lookup.get('AZURE_OPENAI_ENDPOINT') ?? '').trim()
  const resolvedPath = pathValue ?? extendedPath(lookup.get('PATH') ?? '', homedir(), platform)
  const out: NodeJS.ProcessEnv = {}

  for (const [key, value] of entries) {
    const upper = key.toUpperCase()
    if (upper === 'PATH' || upper === 'NO_PROXY') continue
    const matchKey = platform === 'win32' ? upper : key
    const allowedCommon =
      platform === 'win32'
        ? OS_ENV_ALLOWLIST.has(upper) || NETWORK_ENV_ALLOWLIST.has(upper) || WINDOWS_ENV_ALLOWLIST.has(upper)
        : OS_ENV_ALLOWLIST.has(key) || NETWORK_ENV_ALLOWLIST.has(key)
    const allowedCodex = CODEX_ENV_ALLOWLIST.has(matchKey) || (useAzureOpenAi && AZURE_OPENAI_ENV_ALLOWLIST.has(matchKey))
    if (allowedCommon || allowedCodex) out[key] = value
  }

  const noProxy = mergeNoProxy(platform === 'win32' ? [lookup.get('NO_PROXY')] : [lookup.get('no_proxy'), lookup.get('NO_PROXY')])
  out.NO_PROXY = noProxy
  if (platform !== 'win32') out.no_proxy = noProxy
  out.PATH = resolvedPath
  return out
}
