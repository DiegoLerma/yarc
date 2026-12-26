import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { claudeChildEnv, extendedPath } from '../../src/main/core/ai-chat-env.ts'
import { findBinary } from '../../src/main/core/ai-chat-runner.ts'

test('child processes keep Claude auth and proxy settings while dropping unrelated secrets and loader overrides', () => {
  const base: NodeJS.ProcessEnv = {
    HOME: '/home/tester',
    PATH: '/usr/bin',
    HTTPS_PROXY: 'http://127.0.0.1:8080',
    ANTHROPIC_API_KEY: 'sk-ant-test',
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth-tok',
    CLAUDE_CODE_USE_GATEWAY: '1',
    ANTHROPIC_PROFILE: 'work-profile',
    ANTHROPIC_IDENTITY_TOKEN_FILE: '/tmp/id.jwt',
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

  const direct = claudeChildEnv(base, '/usr/bin', 'linux')
  assert.equal(direct.HOME, '/home/tester')
  assert.equal(direct.PATH, '/usr/bin')
  assert.equal(direct.HTTPS_PROXY, 'http://127.0.0.1:8080')
  assert.equal(direct.ANTHROPIC_API_KEY, 'sk-ant-test')
  assert.equal(direct.CLAUDE_CODE_OAUTH_TOKEN, 'oauth-tok')
  assert.equal(direct.CLAUDE_CODE_USE_GATEWAY, '1')
  assert.equal(direct.ANTHROPIC_PROFILE, 'work-profile')
  assert.equal(direct.ANTHROPIC_IDENTITY_TOKEN_FILE, '/tmp/id.jwt')
  for (const dropped of [
    'GITHUB_TOKEN',
    'OPENAI_API_KEY',
    'ELECTRON_RUN_AS_NODE',
    'NODE_OPTIONS',
    'LD_PRELOAD',
    'DYLD_INSERT_LIBRARIES',
    'CLAUDECODE',
    'CLAUDE_CODE_SESSION_ID',
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'AWS_PROFILE',
    'GOOGLE_APPLICATION_CREDENTIALS',
    'VERTEX_REGION_CLAUDE_5_6_SONNET',
    'AZURE_CLIENT_SECRET'
  ]) {
    assert.equal(direct[dropped], undefined, dropped)
  }

  const bedrock = claudeChildEnv({ ...base, CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_BEDROCK_BASE_URL: 'https://bedrock.example' }, '/usr/bin', 'linux')
  assert.equal(bedrock.CLAUDE_CODE_USE_BEDROCK, '1')
  assert.equal(bedrock.ANTHROPIC_BEDROCK_BASE_URL, 'https://bedrock.example')
  assert.equal(bedrock.AWS_ACCESS_KEY_ID, 'AKIA_TEST')
  assert.equal(bedrock.AWS_SECRET_ACCESS_KEY, 'aws-secret')
  assert.equal(bedrock.AWS_BEARER_TOKEN_BEDROCK, 'bedrock-bearer')
  assert.equal(bedrock.AWS_PROFILE, 'bedrock-prof')
  assert.equal(bedrock.GOOGLE_APPLICATION_CREDENTIALS, undefined)
  assert.equal(bedrock.AZURE_CLIENT_SECRET, undefined)
  assert.equal(bedrock.GITHUB_TOKEN, undefined)

  const mantle = claudeChildEnv({ ...base, CLAUDE_CODE_USE_MANTLE: 'true' }, '/usr/bin', 'linux')
  assert.equal(mantle.AWS_PROFILE, 'bedrock-prof')

  const anthropicAws = claudeChildEnv({ ...base, CLAUDE_CODE_USE_ANTHROPIC_AWS: '1', ANTHROPIC_AWS_WORKSPACE_ID: 'ws-1' }, '/usr/bin', 'linux')
  assert.equal(anthropicAws.ANTHROPIC_AWS_WORKSPACE_ID, 'ws-1')
  assert.equal(anthropicAws.AWS_PROFILE, 'bedrock-prof')

  const vertex = claudeChildEnv({ ...base, CLAUDE_CODE_USE_VERTEX: '1', ANTHROPIC_VERTEX_PROJECT_ID: 'v-proj' }, '/usr/bin', 'linux')
  assert.equal(vertex.ANTHROPIC_VERTEX_PROJECT_ID, 'v-proj')
  assert.equal(vertex.CLOUD_ML_REGION, 'us-east5')
  assert.equal(vertex.GOOGLE_APPLICATION_CREDENTIALS, '/tmp/gcp.json')
  assert.equal(vertex.GOOGLE_CLOUD_PROJECT, 'gcp-proj')
  assert.equal(vertex.VERTEX_REGION_CLAUDE_5_6_SONNET, 'us-central1')
  assert.equal(vertex.AWS_SECRET_ACCESS_KEY, undefined)
  assert.equal(vertex.AZURE_CLIENT_SECRET, undefined)

  const anthropicGcp = claudeChildEnv(
    { ...base, CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD: '1', ANTHROPIC_GOOGLE_CLOUD_PROJECT: 'agcp-1', ANTHROPIC_GOOGLE_CLOUD_WORKSPACE_ID: 'gws-1' },
    '/usr/bin',
    'linux'
  )
  assert.equal(anthropicGcp.ANTHROPIC_GOOGLE_CLOUD_PROJECT, 'agcp-1')
  assert.equal(anthropicGcp.ANTHROPIC_GOOGLE_CLOUD_WORKSPACE_ID, 'gws-1')
  assert.equal(anthropicGcp.GOOGLE_APPLICATION_CREDENTIALS, '/tmp/gcp.json')

  const foundry = claudeChildEnv({ ...base, CLAUDE_CODE_USE_FOUNDRY: '1', ANTHROPIC_FOUNDRY_RESOURCE: 'res-1' }, '/usr/bin', 'linux')
  assert.equal(foundry.ANTHROPIC_FOUNDRY_RESOURCE, 'res-1')
  assert.equal(foundry.AZURE_TENANT_ID, 'tenant-1')
  assert.equal(foundry.AZURE_CLIENT_ID, 'client-1')
  assert.equal(foundry.AZURE_CLIENT_SECRET, 'azure-secret')
  assert.equal(foundry.AWS_SECRET_ACCESS_KEY, undefined)
  assert.equal(foundry.GOOGLE_APPLICATION_CREDENTIALS, undefined)
})

test('Windows environment filtering matches case-insensitively and resolves colliding keys consistently', () => {
  const winVertex = claudeChildEnv(
    { claude_code_use_vertex: 'true', vertex_region_claude_5_6_sonnet: 'us-east5', github_token: 'nope', userprofile: 'C:\\Users\\Ada' },
    'C:\\bin',
    'win32'
  )
  assert.equal(winVertex.claude_code_use_vertex, 'true')
  assert.equal(winVertex.vertex_region_claude_5_6_sonnet, 'us-east5')
  assert.equal(winVertex.userprofile, 'C:\\Users\\Ada')
  assert.equal(winVertex.github_token, undefined)

  const disabledWins = claudeChildEnv({ claude_code_use_bedrock: '1', CLAUDE_CODE_USE_BEDROCK: '0', aws_profile: 'prod' }, 'C:\\bin', 'win32')
  assert.equal(disabledWins.CLAUDE_CODE_USE_BEDROCK, '0')
  assert.equal(disabledWins.claude_code_use_bedrock, undefined)
  assert.equal(disabledWins.aws_profile, undefined)

  const enabledWins = claudeChildEnv({ claude_code_use_bedrock: '0', CLAUDE_CODE_USE_BEDROCK: '1', aws_profile: 'prod', AWS_PROFILE: 'first' }, 'C:\\bin', 'win32')
  assert.equal(enabledWins.CLAUDE_CODE_USE_BEDROCK, '1')
  assert.equal(enabledWins.claude_code_use_bedrock, undefined)
  assert.equal(enabledWins.AWS_PROFILE, 'first')
  assert.equal(enabledWins.aws_profile, undefined)
})

test('executable lookup ignores relative PATH entries and refuses .cmd shims on Windows', () => {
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
    assert.equal(findBinary('claude', winDir, 'win32'), undefined)

    const exe = join(winDir, 'claude.exe')
    writeFileSync(exe, '')
    assert.equal(findBinary('claude', winDir, 'win32'), exe)
    assert.equal(findBinary('claude', 'relative/bin', 'linux'), undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
