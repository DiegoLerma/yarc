import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import type { AiChatProvider } from '../../shared/ai-chat.ts'

/**
 * Desktop launches (macOS Finder, Linux launchers, Windows shortcuts) often inherit a stripped PATH.
 * Some fallback directories are user-writable (same trust boundary as the user's shell PATH), so YARC surfaces the resolved executable path on first start and in provider info.
 */
export function extendedPath(basePath = process.env.PATH ?? '', home = homedir(), platform = process.platform): string {
  const sep = platform === 'win32' ? ';' : ':'
  const isAbs = platform === 'win32' ? win32.isAbsolute : posix.isAbsolute
  const dirs = basePath
    .split(sep)
    .filter((entry) => !!entry && entry !== '.' && entry !== './' && isAbs(entry))
  const add = (dir: string): void => {
    if (dir && !dirs.includes(dir) && existsSync(dir)) dirs.push(dir)
  }
  if (platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA
    if (localApp) {
      add(join(localApp, 'Programs', 'claude'))
      add(join(localApp, 'Microsoft', 'WinGet', 'Links'))
    }
    add(join(home, '.local', 'bin'))
    add(join(home, 'AppData', 'Roaming', 'npm'))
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
        // An unreadable nvm folder should not block other PATH locations.
      }
    }
  }
  return dirs.join(sep)
}

const COMMON_ENV_ALLOWLIST = new Set([
  'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TMP', 'TEMP',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TERM', 'NO_COLOR', 'COLORTERM',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'REQUESTS_CA_BUNDLE'
])

const WINDOWS_ENV_ALLOWLIST = new Set([
  'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA',
  'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'NUMBER_OF_PROCESSORS', 'OS', 'PROCESSOR_ARCHITECTURE'
])

const PROVIDER_ENV_ALLOWLIST: Record<AiChatProvider, ReadonlySet<string>> = {
  claude: new Set([
    'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN',
    'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS',
    'ANTHROPIC_PROFILE', 'ANTHROPIC_FEDERATION_RULE_ID', 'ANTHROPIC_ORGANIZATION_ID', 'ANTHROPIC_IDENTITY_TOKEN_FILE',
    'CLAUDE_CODE_USE_GATEWAY', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_USE_ANTHROPIC_AWS',
    'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_USE_FOUNDRY',
    'CLAUDE_CODE_SKIP_BEDROCK_AUTH', 'CLAUDE_CODE_SKIP_MANTLE_AUTH', 'CLAUDE_CODE_SKIP_ANTHROPIC_AWS_AUTH',
    'CLAUDE_CODE_SKIP_VERTEX_AUTH', 'CLAUDE_CODE_SKIP_ANTHROPIC_GOOGLE_CLOUD_AUTH', 'CLAUDE_CODE_SKIP_FOUNDRY_AUTH',
    'ANTHROPIC_BEDROCK_BASE_URL', 'ANTHROPIC_BEDROCK_MANTLE_BASE_URL', 'ANTHROPIC_BEDROCK_REGION_PREFIX', 'ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION',
    'ANTHROPIC_AWS_API_KEY', 'ANTHROPIC_AWS_BASE_URL', 'ANTHROPIC_AWS_WORKSPACE_ID',
    'ANTHROPIC_VERTEX_PROJECT_ID', 'ANTHROPIC_VERTEX_BASE_URL',
    'ANTHROPIC_GOOGLE_CLOUD_BASE_URL', 'ANTHROPIC_GOOGLE_CLOUD_LOCATION', 'ANTHROPIC_GOOGLE_CLOUD_PROJECT', 'ANTHROPIC_GOOGLE_CLOUD_WORKSPACE_ID',
    'ANTHROPIC_FOUNDRY_API_KEY', 'ANTHROPIC_FOUNDRY_AUTH_TOKEN', 'ANTHROPIC_FOUNDRY_RESOURCE', 'ANTHROPIC_FOUNDRY_BASE_URL'
  ]),
  codex: new Set(['CODEX_HOME', 'OPENAI_API_KEY', 'OPENAI_BASE_URL'])
}

const CLAUDE_AWS_ENV_ALLOWLIST = new Set([
  'AWS_REGION', 'AWS_DEFAULT_REGION', 'AWS_PROFILE', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK', 'AWS_CONFIG_FILE', 'AWS_SHARED_CREDENTIALS_FILE',
  'AWS_WEB_IDENTITY_TOKEN_FILE', 'AWS_ROLE_ARN', 'AWS_ROLE_SESSION_NAME',
  'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI', 'AWS_CONTAINER_CREDENTIALS_FULL_URI', 'AWS_CONTAINER_AUTHORIZATION_TOKEN'
])

const CLAUDE_GCP_ENV_ALLOWLIST = new Set(['CLOUD_ML_REGION', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT'])

const CLAUDE_AZURE_ENV_ALLOWLIST = new Set([
  'AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_FEDERATED_TOKEN_FILE', 'AZURE_AUTHORITY_HOST', 'AZURE_CONFIG_DIR'
])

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

/** Child CLIs get an allowlisted environment so unrelated secrets and loader overrides never leak across processes. */
export function childEnvFor(
  provider: AiChatProvider,
  baseEnv: NodeJS.ProcessEnv = process.env,
  pathValue?: string,
  platform = process.platform
): NodeJS.ProcessEnv {
  const providerAllowed = PROVIDER_ENV_ALLOWLIST[provider]
  const entries = normalizeEnvEntries(baseEnv, platform)
  const lookup = new Map<string, string>(entries.map(([key, value]) => [platform === 'win32' ? key.toUpperCase() : key, value]))
  const useAws = provider === 'claude' && (isTruthyEnv(lookup.get('CLAUDE_CODE_USE_BEDROCK')) || isTruthyEnv(lookup.get('CLAUDE_CODE_USE_MANTLE')) || isTruthyEnv(lookup.get('CLAUDE_CODE_USE_ANTHROPIC_AWS')))
  const useGcp = provider === 'claude' && (isTruthyEnv(lookup.get('CLAUDE_CODE_USE_VERTEX')) || isTruthyEnv(lookup.get('CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD')))
  const useAzure = provider === 'claude' && isTruthyEnv(lookup.get('CLAUDE_CODE_USE_FOUNDRY'))
  const rawPath = lookup.get('PATH') ?? ''
  const resolvedPath = pathValue ?? extendedPath(rawPath, homedir(), platform)
  const out: NodeJS.ProcessEnv = {}
  for (const [key, value] of entries) {
    const upper = key.toUpperCase()
    if (upper === 'PATH') continue
    const matchKey = platform === 'win32' ? upper : key
    const allowedCloud =
      (useAws && CLAUDE_AWS_ENV_ALLOWLIST.has(matchKey)) ||
      (useGcp && (CLAUDE_GCP_ENV_ALLOWLIST.has(matchKey) || /^VERTEX_REGION_[A-Z0-9_]+$/.test(matchKey))) ||
      (useAzure && CLAUDE_AZURE_ENV_ALLOWLIST.has(matchKey))
    if (platform === 'win32') {
      if (COMMON_ENV_ALLOWLIST.has(upper) || WINDOWS_ENV_ALLOWLIST.has(upper) || providerAllowed.has(upper) || allowedCloud) {
        out[key] = value
      }
    } else if (COMMON_ENV_ALLOWLIST.has(key) || providerAllowed.has(key) || allowedCloud) {
      out[key] = value
    }
  }
  out.PATH = resolvedPath
  return out
}
