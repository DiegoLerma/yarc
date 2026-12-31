import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { claudeChildEnv, cliHelpEnv, codexChildEnv, extendedPath } from '../../src/main/core/ai-chat-env.ts'
import { AiChatRunner, findBinary } from '../../src/main/core/ai-chat-runner.ts'

function sampleEnv(): NodeJS.ProcessEnv {
  return {
    HOME: '/home/tester',
    PATH: '/usr/bin',
    HTTPS_PROXY: 'http://127.0.0.1:8080',
    NO_PROXY: 'corp.internal',
    no_proxy: 'intranet.local',
    ANTHROPIC_API_KEY: 'sk-ant-test',
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth-tok',
    CLAUDE_CODE_USE_GATEWAY: '1',
    ANTHROPIC_PROFILE: 'work-profile',
    ANTHROPIC_MODEL: 'custom-opus-deployment',
    ANTHROPIC_DEFAULT_SONNET_MODEL: 'custom-sonnet-deployment',
    ANTHROPIC_SMALL_FAST_MODEL: 'custom-haiku-deployment',
    ANTHROPIC_AWS_API_KEY: 'aws-anthropic-key',
    ANTHROPIC_FOUNDRY_API_KEY: 'foundry-key',
    ANTHROPIC_FOUNDRY_AUTH_TOKEN: 'foundry-token',
    GITHUB_TOKEN: 'ghp-secret',
    OPENAI_API_KEY: 'sk-openai-secret',
    ELECTRON_RUN_AS_NODE: '1',
    NODE_OPTIONS: '--require /tmp/hook.js',
    LD_PRELOAD: '/tmp/evil.so',
    DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib',
    CLAUDECODE: '1',
    CLAUDE_CODE_SESSION_ID: 'parent-session',
    AWS_ACCESS_KEY_ID: 'AKIA_TEST',
    AWS_SECRET_ACCESS_KEY: 'aws-secret',
    AWS_PROFILE: 'bedrock-prof',
    AWS_BEARER_TOKEN_BEDROCK: 'bedrock-bearer',
    GOOGLE_APPLICATION_CREDENTIALS: '/tmp/gcp.json',
    GOOGLE_CLOUD_PROJECT: 'gcp-proj',
    CLOUD_ML_REGION: 'us-east5',
    VERTEX_REGION_CLAUDE_5_6_SONNET: 'us-central1',
    AZURE_TENANT_ID: 'tenant-1',
    AZURE_CLIENT_ID: 'client-1',
    AZURE_CLIENT_SECRET: 'azure-secret'
  }
}

test('Claude keeps its own auth, model overrides, and proxy bypass while dropping unrelated secrets and loader overrides', () => {
  const base = sampleEnv()
  const direct = claudeChildEnv(base, '/usr/bin', 'linux')

  assert.equal(direct.HOME, '/home/tester')
  assert.equal(direct.PATH, '/usr/bin')
  assert.equal(direct.HTTPS_PROXY, 'http://127.0.0.1:8080')
  assert.equal(direct.NO_PROXY, 'intranet.local,corp.internal,127.0.0.1,localhost,::1')
  assert.equal(direct.no_proxy, 'intranet.local,corp.internal,127.0.0.1,localhost,::1')
  const wildcardNoProxy = claudeChildEnv({ ...base, NO_PROXY: '*', no_proxy: '' }, '/usr/bin', 'linux')
  assert.equal(wildcardNoProxy.NO_PROXY, '*')
  assert.equal(wildcardNoProxy.no_proxy, '*')
  assert.equal(direct.ANTHROPIC_API_KEY, 'sk-ant-test')
  assert.equal(direct.CLAUDE_CODE_OAUTH_TOKEN, 'oauth-tok')
  assert.equal(direct.ANTHROPIC_MODEL, 'custom-opus-deployment')
  assert.equal(direct.ANTHROPIC_DEFAULT_SONNET_MODEL, 'custom-sonnet-deployment')
  assert.equal(direct.ANTHROPIC_SMALL_FAST_MODEL, 'custom-haiku-deployment')

  for (const dropped of [
    'GITHUB_TOKEN',
    'OPENAI_API_KEY',
    'ELECTRON_RUN_AS_NODE',
    'NODE_OPTIONS',
    'LD_PRELOAD',
    'DYLD_INSERT_LIBRARIES',
    'CLAUDECODE',
    'CLAUDE_CODE_SESSION_ID',
    'ANTHROPIC_AWS_API_KEY',
    'ANTHROPIC_FOUNDRY_API_KEY',
    'ANTHROPIC_FOUNDRY_AUTH_TOKEN',
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'AWS_BEARER_TOKEN_BEDROCK',
    'GOOGLE_APPLICATION_CREDENTIALS',
    'VERTEX_REGION_CLAUDE_5_6_SONNET',
    'AZURE_CLIENT_SECRET'
  ]) {
    assert.equal(direct[dropped], undefined, dropped)
  }

  const helpOnly = cliHelpEnv(base, '/usr/bin', 'linux')
  assert.equal(helpOnly.HOME, '/home/tester')
  assert.equal(helpOnly.PATH, '/usr/bin')
  assert.equal(helpOnly.ANTHROPIC_API_KEY, undefined)
  assert.equal(helpOnly.CLAUDE_CODE_OAUTH_TOKEN, undefined)
  assert.equal(helpOnly.OPENAI_API_KEY, undefined)
  assert.equal(helpOnly.HTTPS_PROXY, undefined)
})

test('Codex keeps only OpenAI and Codex auth with loopback proxy bypass and gates Azure OpenAI keys on endpoint', () => {
  const base = {
    ...sampleEnv(),
    CODEX_HOME: '/home/tester/.codex',
    CODEX_API_KEY: 'codex-key',
    CODEX_CA_CERTIFICATE: '/etc/ssl/corp-ca.pem',
    OPENAI_BASE_URL: 'https://api.example/v1',
    AZURE_OPENAI_API_KEY: 'az-openai-secret',
    AZURE_OPENAI_API_VERSION: '2025-04-01'
  }
  const direct = codexChildEnv(base, '/usr/bin', 'linux')
  assert.equal(direct.HOME, '/home/tester')
  assert.equal(direct.CODEX_HOME, '/home/tester/.codex')
  assert.equal(direct.CODEX_API_KEY, 'codex-key')
  assert.equal(direct.CODEX_CA_CERTIFICATE, '/etc/ssl/corp-ca.pem')
  assert.equal(direct.OPENAI_API_KEY, 'sk-openai-secret')
  assert.equal(direct.OPENAI_BASE_URL, 'https://api.example/v1')
  assert.equal(direct.NO_PROXY, 'intranet.local,corp.internal,127.0.0.1,localhost,::1')
  assert.equal(direct.no_proxy, 'intranet.local,corp.internal,127.0.0.1,localhost,::1')
  const codexHelp = cliHelpEnv(base, '/usr/bin', 'linux', 'codex')
  assert.equal(codexHelp.CODEX_HOME, '/home/tester/.codex')
  assert.equal(codexHelp.CODEX_API_KEY, undefined)
  assert.equal(codexHelp.OPENAI_API_KEY, undefined)
  assert.equal(codexHelp.HTTPS_PROXY, undefined)
  assert.equal(cliHelpEnv(base, '/usr/bin', 'linux', 'claude').CODEX_HOME, undefined)
  for (const dropped of [
    'ANTHROPIC_API_KEY',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'GITHUB_TOKEN',
    'ELECTRON_RUN_AS_NODE',
    'NODE_OPTIONS',
    'LD_PRELOAD',
    'DYLD_INSERT_LIBRARIES',
    'AWS_SECRET_ACCESS_KEY',
    'GOOGLE_APPLICATION_CREDENTIALS',
    'AZURE_CLIENT_SECRET',
    'AZURE_OPENAI_API_KEY',
    'AZURE_OPENAI_API_VERSION'
  ]) {
    assert.equal(direct[dropped], undefined, dropped)
  }

  const azure = codexChildEnv({ ...base, AZURE_OPENAI_ENDPOINT: 'https://my-resource.openai.azure.com' }, '/usr/bin', 'linux')
  assert.equal(azure.AZURE_OPENAI_ENDPOINT, 'https://my-resource.openai.azure.com')
  assert.equal(azure.AZURE_OPENAI_API_KEY, 'az-openai-secret')
  assert.equal(azure.AZURE_OPENAI_API_VERSION, '2025-04-01')

  const wildcard = codexChildEnv({ ...base, NO_PROXY: '*', no_proxy: '' }, '/usr/bin', 'linux')
  assert.equal(wildcard.NO_PROXY, '*')
  assert.equal(wildcard.no_proxy, '*')
})

test('cloud provider credentials pass through only when their matching provider switch is enabled', () => {
  const base = sampleEnv()

  const bedrock = claudeChildEnv({ ...base, CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_BEDROCK_BASE_URL: 'https://bedrock.example' }, '/usr/bin', 'linux')
  assert.equal(bedrock.AWS_ACCESS_KEY_ID, 'AKIA_TEST')
  assert.equal(bedrock.AWS_BEARER_TOKEN_BEDROCK, 'bedrock-bearer')
  assert.equal(bedrock.ANTHROPIC_BEDROCK_BASE_URL, 'https://bedrock.example')
  assert.equal(bedrock.ANTHROPIC_AWS_API_KEY, undefined)
  assert.equal(bedrock.ANTHROPIC_FOUNDRY_API_KEY, undefined)
  assert.equal(bedrock.GOOGLE_APPLICATION_CREDENTIALS, undefined)

  const mantle = claudeChildEnv({ ...base, CLAUDE_CODE_USE_MANTLE: 'true' }, '/usr/bin', 'linux')
  assert.equal(mantle.AWS_PROFILE, 'bedrock-prof')
  assert.equal(mantle.AWS_BEARER_TOKEN_BEDROCK, undefined)
  assert.equal(mantle.ANTHROPIC_AWS_API_KEY, undefined)

  const anthropicAws = claudeChildEnv({ ...base, CLAUDE_CODE_USE_ANTHROPIC_AWS: '1', ANTHROPIC_AWS_WORKSPACE_ID: 'ws-1' }, '/usr/bin', 'linux')
  assert.equal(anthropicAws.ANTHROPIC_AWS_API_KEY, 'aws-anthropic-key')
  assert.equal(anthropicAws.ANTHROPIC_AWS_WORKSPACE_ID, 'ws-1')
  assert.equal(anthropicAws.AWS_PROFILE, 'bedrock-prof')
  assert.equal(anthropicAws.AWS_BEARER_TOKEN_BEDROCK, undefined)

  const vertex = claudeChildEnv({ ...base, CLAUDE_CODE_USE_VERTEX: '1', ANTHROPIC_VERTEX_PROJECT_ID: 'v-proj' }, '/usr/bin', 'linux')
  assert.equal(vertex.ANTHROPIC_VERTEX_PROJECT_ID, 'v-proj')
  assert.equal(vertex.GOOGLE_APPLICATION_CREDENTIALS, '/tmp/gcp.json')
  assert.equal(vertex.VERTEX_REGION_CLAUDE_5_6_SONNET, 'us-central1')
  assert.equal(vertex.AWS_SECRET_ACCESS_KEY, undefined)

  const anthropicGcp = claudeChildEnv({ ...base, CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD: '1', ANTHROPIC_GOOGLE_CLOUD_PROJECT: 'agcp-1' }, '/usr/bin', 'linux')
  assert.equal(anthropicGcp.ANTHROPIC_GOOGLE_CLOUD_PROJECT, 'agcp-1')
  assert.equal(anthropicGcp.GOOGLE_APPLICATION_CREDENTIALS, '/tmp/gcp.json')
  assert.equal(anthropicGcp.VERTEX_REGION_CLAUDE_5_6_SONNET, undefined)

  const foundry = claudeChildEnv({ ...base, CLAUDE_CODE_USE_FOUNDRY: '1', ANTHROPIC_FOUNDRY_RESOURCE: 'res-1' }, '/usr/bin', 'linux')
  assert.equal(foundry.ANTHROPIC_FOUNDRY_API_KEY, 'foundry-key')
  assert.equal(foundry.ANTHROPIC_FOUNDRY_AUTH_TOKEN, 'foundry-token')
  assert.equal(foundry.AZURE_CLIENT_SECRET, 'azure-secret')
  assert.equal(foundry.AWS_SECRET_ACCESS_KEY, undefined)
})

test('Windows environment filtering matches case-insensitively and merges loopback proxy exclusions once', () => {
  const winVertex = claudeChildEnv(
    { claude_code_use_vertex: 'true', vertex_region_claude_5_6_sonnet: 'us-east5', github_token: 'nope', userprofile: 'C:\\Users\\Ada', no_proxy: 'corp.local' },
    'C:\\bin',
    'win32'
  )
  assert.equal(winVertex.claude_code_use_vertex, 'true')
  assert.equal(winVertex.vertex_region_claude_5_6_sonnet, 'us-east5')
  assert.equal(winVertex.userprofile, 'C:\\Users\\Ada')
  assert.equal(winVertex.NO_PROXY, 'corp.local,127.0.0.1,localhost,::1')
  assert.equal(winVertex.no_proxy, undefined)
  assert.equal(winVertex.github_token, undefined)

  const disabledWins = claudeChildEnv({ claude_code_use_bedrock: '1', CLAUDE_CODE_USE_BEDROCK: '0', aws_profile: 'prod' }, 'C:\\bin', 'win32')
  assert.equal(disabledWins.CLAUDE_CODE_USE_BEDROCK, '0')
  assert.equal(disabledWins.claude_code_use_bedrock, undefined)
  assert.equal(disabledWins.aws_profile, undefined)

  const enabledWins = claudeChildEnv({ claude_code_use_bedrock: '0', CLAUDE_CODE_USE_BEDROCK: '1', aws_profile: 'prod', AWS_PROFILE: 'first' }, 'C:\\bin', 'win32')
  assert.equal(enabledWins.CLAUDE_CODE_USE_BEDROCK, '1')
  assert.equal(enabledWins.claude_code_use_bedrock, undefined)
  assert.equal(enabledWins.AWS_PROFILE, 'first')

  const winCodexHelp = cliHelpEnv({ Codex_Home: 'C:\\Users\\Ada\\.codex', openai_api_key: 'secret' }, 'C:\\bin', 'win32', 'codex')
  assert.equal(winCodexHelp.CODEX_HOME, 'C:\\Users\\Ada\\.codex')
  assert.equal(winCodexHelp.Codex_Home, undefined)
  assert.equal(winCodexHelp.openai_api_key, undefined)
  assert.equal(enabledWins.aws_profile, undefined)
})

test('executable lookup ignores relative PATH entries, refuses .cmd wrappers on Windows, and explains the native installer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-bin-lookup-'))
  try {
    const cleanPath = extendedPath('.:./:relative/bin:/usr/bin', root, 'linux')
    const parts = cleanPath.split(':')
    assert.equal(parts.includes('.'), false)
    assert.equal(parts.includes('./'), false)
    assert.equal(parts.includes('relative/bin'), false)
    assert.equal(parts.includes('/usr/bin'), true)

    const winDir = join(root, 'win-bin')
    mkdirSync(winDir, { recursive: true })
    writeFileSync(join(winDir, 'claude.cmd'), '@echo off\n')
    writeFileSync(join(winDir, 'codex.cmd'), '@echo off\n')
    assert.equal(findBinary('claude', winDir, 'win32'), undefined)
    assert.equal(findBinary('codex', winDir, 'win32'), undefined)

    const runner = new AiChatRunner(join(root, 'user-data'))
    const winEnv = { PATH: winDir, USERPROFILE: root, LOCALAPPDATA: join(root, 'local-app') }
    const detected = await runner.detectProvidersAsync(winEnv, 'win32')
    const detectedClaude = detected.providers.find((entry) => entry.id === 'claude')!
    assert.equal(detectedClaude.available, false)
    assert.match(detectedClaude.detail ?? '', /claude\.exe/i)

    const detectedCodex = detected.providers.find((entry) => entry.id === 'codex')!
    assert.equal(detectedCodex.available, false)
    assert.match(detectedCodex.detail ?? '', /codex\.exe/i)

    const claudeExe = join(winDir, 'claude.exe')
    const codexExe = join(winDir, 'codex.exe')
    writeFileSync(claudeExe, '')
    writeFileSync(codexExe, '')
    assert.equal(findBinary('claude', winDir, 'win32'), claudeExe)
    assert.equal(findBinary('codex', winDir, 'win32'), codexExe)
    assert.equal(findBinary('claude', 'relative/bin', 'linux'), undefined)
    runner.disposeAll()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
