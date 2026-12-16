import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { claudeArgs, spawnClaudeProcess } from '../../src/main/core/ai-chat-claude.ts'
import { childEnvFor } from '../../src/main/core/ai-chat-runner.ts'

const noopEvents = { onDelta: () => {}, onThinking: () => {}, onTool: () => {}, onPermission: () => {}, onDone: () => {}, onError: () => {}, onExit: () => {} }

test('Claude receives its own auth and gateway settings while cloud credentials stay gated per active provider', () => {
  const base: NodeJS.ProcessEnv = {
    HOME: '/home/tester',
    ANTHROPIC_PROFILE: 'work',
    ANTHROPIC_FEDERATION_RULE_ID: 'rule-1',
    ANTHROPIC_ORGANIZATION_ID: 'org-1',
    ANTHROPIC_IDENTITY_TOKEN_FILE: '/tmp/oidc',
    ANTHROPIC_CUSTOM_HEADERS: 'X-Team: core',
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth-tok',
    CLAUDE_CODE_USE_GATEWAY: '1',
    AWS_ACCESS_KEY_ID: 'AKIA_TEST',
    AWS_SECRET_ACCESS_KEY: 'aws-secret',
    AWS_BEARER_TOKEN_BEDROCK: 'bedrock-bearer',
    AWS_PROFILE: 'bedrock-prof',
    CLOUD_ML_REGION: 'us-east5',
    GOOGLE_APPLICATION_CREDENTIALS: '/tmp/gcp.json',
    GOOGLE_CLOUD_PROJECT: 'gcp-proj',
    VERTEX_REGION_CLAUDE_4_6_SONNET: 'us-central1',
    AZURE_TENANT_ID: 'tenant-1',
    AZURE_CLIENT_ID: 'client-1',
    AZURE_CLIENT_SECRET: 'azure-secret',
    ANTHROPIC_FOUNDRY_API_KEY: 'foundry-key',
    GITHUB_TOKEN: 'ghp_nope'
  }

  const disabled = childEnvFor('claude', { ...base, CLAUDE_CODE_USE_BEDROCK: '0', CLAUDE_CODE_USE_VERTEX: 'false', CLAUDE_CODE_USE_FOUNDRY: '', claude_code_use_bedrock: '1' }, '/bin', 'linux')
  assert.equal(disabled.ANTHROPIC_PROFILE, 'work')
  assert.equal(disabled.ANTHROPIC_FEDERATION_RULE_ID, 'rule-1')
  assert.equal(disabled.ANTHROPIC_ORGANIZATION_ID, 'org-1')
  assert.equal(disabled.ANTHROPIC_IDENTITY_TOKEN_FILE, '/tmp/oidc')
  assert.equal(disabled.ANTHROPIC_CUSTOM_HEADERS, 'X-Team: core')
  assert.equal(disabled.CLAUDE_CODE_OAUTH_TOKEN, 'oauth-tok')
  assert.equal(disabled.CLAUDE_CODE_USE_GATEWAY, '1')
  assert.equal(disabled.ANTHROPIC_FOUNDRY_API_KEY, 'foundry-key')
  for (const blocked of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_BEARER_TOKEN_BEDROCK', 'AWS_PROFILE', 'CLOUD_ML_REGION', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT', 'VERTEX_REGION_CLAUDE_4_6_SONNET', 'AZURE_TENANT_ID', 'AZURE_CLIENT_SECRET', 'GITHUB_TOKEN', 'claude_code_use_bedrock']) {
    assert.equal(disabled[blocked], undefined)
  }

  const bedrock = childEnvFor('claude', { ...base, CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_BEDROCK_BASE_URL: 'https://bedrock.example' }, '/bin', 'linux')
  assert.equal(bedrock.CLAUDE_CODE_USE_BEDROCK, '1')
  assert.equal(bedrock.ANTHROPIC_BEDROCK_BASE_URL, 'https://bedrock.example')
  assert.equal(bedrock.AWS_ACCESS_KEY_ID, 'AKIA_TEST')
  assert.equal(bedrock.AWS_SECRET_ACCESS_KEY, 'aws-secret')
  assert.equal(bedrock.AWS_BEARER_TOKEN_BEDROCK, 'bedrock-bearer')
  assert.equal(bedrock.AWS_PROFILE, 'bedrock-prof')
  assert.equal(bedrock.GOOGLE_APPLICATION_CREDENTIALS, undefined)
  assert.equal(bedrock.AZURE_CLIENT_SECRET, undefined)
  assert.equal(bedrock.GITHUB_TOKEN, undefined)

  const mantle = childEnvFor('claude', { ...base, CLAUDE_CODE_USE_MANTLE: 'true' }, '/bin', 'linux')
  assert.equal(mantle.AWS_PROFILE, 'bedrock-prof')

  const anthropicAws = childEnvFor('claude', { ...base, CLAUDE_CODE_USE_ANTHROPIC_AWS: '1', ANTHROPIC_AWS_WORKSPACE_ID: 'ws-1' }, '/bin', 'linux')
  assert.equal(anthropicAws.ANTHROPIC_AWS_WORKSPACE_ID, 'ws-1')
  assert.equal(anthropicAws.AWS_PROFILE, 'bedrock-prof')

  const codex = childEnvFor('codex', { ...base, CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '1', CLAUDE_CODE_USE_FOUNDRY: '1', CLAUDE_CODE_USE_ANTHROPIC_AWS: '1', CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD: '1' }, '/bin', 'linux')
  for (const blocked of ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_GATEWAY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_PROFILE', 'AWS_SECRET_ACCESS_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'AZURE_CLIENT_SECRET']) {
    assert.equal(codex[blocked], undefined)
  }

  const vertex = childEnvFor('claude', { ...base, CLAUDE_CODE_USE_VERTEX: '1', ANTHROPIC_VERTEX_PROJECT_ID: 'v-proj' }, '/bin', 'linux')
  assert.equal(vertex.ANTHROPIC_VERTEX_PROJECT_ID, 'v-proj')
  assert.equal(vertex.CLOUD_ML_REGION, 'us-east5')
  assert.equal(vertex.GOOGLE_APPLICATION_CREDENTIALS, '/tmp/gcp.json')
  assert.equal(vertex.GOOGLE_CLOUD_PROJECT, 'gcp-proj')
  assert.equal(vertex.VERTEX_REGION_CLAUDE_4_6_SONNET, 'us-central1')
  assert.equal(vertex.AWS_SECRET_ACCESS_KEY, undefined)
  assert.equal(vertex.AZURE_CLIENT_SECRET, undefined)

  const anthropicGcp = childEnvFor('claude', { ...base, CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD: '1', ANTHROPIC_GOOGLE_CLOUD_PROJECT: 'agcp-1', ANTHROPIC_GOOGLE_CLOUD_WORKSPACE_ID: 'gws-1' }, '/bin', 'linux')
  assert.equal(anthropicGcp.ANTHROPIC_GOOGLE_CLOUD_PROJECT, 'agcp-1')
  assert.equal(anthropicGcp.ANTHROPIC_GOOGLE_CLOUD_WORKSPACE_ID, 'gws-1')
  assert.equal(anthropicGcp.GOOGLE_APPLICATION_CREDENTIALS, '/tmp/gcp.json')

  const foundry = childEnvFor('claude', { ...base, CLAUDE_CODE_USE_FOUNDRY: '1', ANTHROPIC_FOUNDRY_RESOURCE: 'res-1' }, '/bin', 'linux')
  assert.equal(foundry.ANTHROPIC_FOUNDRY_RESOURCE, 'res-1')
  assert.equal(foundry.AZURE_TENANT_ID, 'tenant-1')
  assert.equal(foundry.AZURE_CLIENT_ID, 'client-1')
  assert.equal(foundry.AZURE_CLIENT_SECRET, 'azure-secret')
  assert.equal(foundry.AWS_SECRET_ACCESS_KEY, undefined)
  assert.equal(foundry.GOOGLE_APPLICATION_CREDENTIALS, undefined)
})

test('Windows environment filtering matches case-insensitively and deduplicates colliding keys consistently with flag evaluation', () => {
  const winVertex = childEnvFor('claude', { claude_code_use_vertex: 'true', vertex_region_claude_4_6_sonnet: 'us-east5', github_token: 'nope' }, 'C:\\bin', 'win32')
  assert.equal(winVertex.claude_code_use_vertex, 'true')
  assert.equal(winVertex.vertex_region_claude_4_6_sonnet, 'us-east5')
  assert.equal(winVertex.github_token, undefined)

  const disabledWins = childEnvFor('claude', { claude_code_use_bedrock: '1', CLAUDE_CODE_USE_BEDROCK: '0', aws_profile: 'prod' }, 'C:\\bin', 'win32')
  assert.equal(disabledWins.CLAUDE_CODE_USE_BEDROCK, '0')
  assert.equal(disabledWins.claude_code_use_bedrock, undefined)
  assert.equal(disabledWins.aws_profile, undefined)

  const enabledWins = childEnvFor('claude', { claude_code_use_bedrock: '0', CLAUDE_CODE_USE_BEDROCK: '1', aws_profile: 'prod', AWS_PROFILE: 'first' }, 'C:\\bin', 'win32')
  assert.equal(enabledWins.CLAUDE_CODE_USE_BEDROCK, '1')
  assert.equal(enabledWins.claude_code_use_bedrock, undefined)
  assert.equal(enabledWins.AWS_PROFILE, 'first')
  assert.equal(enabledWins.aws_profile, undefined)
})

test('Claude auth errors surface the documented sign-in, API key, and cloud provider guidance', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-claude-auth-hint-'))
  try {
    for (const stderrLine of ['Please log in to continue', 'Error: Invalid API key']) {
      const stub = join(root, 'fake-claude')
      writeFileSync(stub, `#!/bin/sh\necho "${stderrLine}" >&2\nexit 1\n`)
      chmodSync(stub, 0o755)
      const exitMessage = await new Promise<string | undefined>((resolve) => {
        spawnClaudeProcess(
          { binary: stub, cwd: root, env: process.env, mode: 'browser-only', model: 'default', effort: 'medium' },
          { ...noopEvents, onExit: resolve }
        )
      })
      assert.match(exitMessage ?? '', /claude auth login/i)
      assert.match(exitMessage ?? '', /API key or cloud provider/i)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('claudeArgs routes full-access permission prompts over stdio and disables prompts in browser-only', () => {
  const browser = claudeArgs({ mode: 'browser-only', effort: 'medium', model: 'default', systemPrompt: 'sys' }, '{"mcpServers":{}}')
  assert.equal(browser[browser.indexOf('--tools') + 1], '')
  assert.ok(browser.includes('--strict-mcp-config'))
  assert.equal(browser[browser.indexOf('--permission-mode') + 1], 'manual')
  assert.equal(browser[browser.indexOf('--permission-prompts') + 1], 'none')
  assert.equal(browser.includes('--permission-prompt-tool'), false)
  assert.equal(browser[browser.indexOf('--allowedTools') + 1], 'mcp__yarc_panel__*')

  const full = claudeArgs({ mode: 'full-access', effort: 'high', model: 'opus', systemPrompt: 'sys' }, '{"mcpServers":{}}')
  assert.equal(full.includes('--tools'), false)
  assert.equal(full.includes('--strict-mcp-config'), false)
  assert.equal(full[full.indexOf('--permission-mode') + 1], 'manual')
  assert.equal(full[full.indexOf('--permission-prompts') + 1], 'host')
  assert.equal(full[full.indexOf('--permission-prompt-tool') + 1], 'stdio')
  assert.equal(full[full.indexOf('--model') + 1], 'opus')
})
