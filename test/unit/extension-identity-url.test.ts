import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clampNonInteractiveTimeout, isAllowedAuthUrl, isAuthRedirectMatch } from '../../src/main/net/extension-identity-url.ts'

test('identity auth URL validation accepts https and loopback http, rejects other schemes and hosts', () => {
  assert.equal(isAllowedAuthUrl('https://claude.ai/oauth/authorize'), true)
  assert.equal(isAllowedAuthUrl('http://127.0.0.1:4321/auth'), true)
  assert.equal(isAllowedAuthUrl('http://localhost/auth'), true)
  assert.equal(isAllowedAuthUrl('http://example.com/auth'), false)
  assert.equal(isAllowedAuthUrl('file:///etc/passwd'), false)
  assert.equal(isAllowedAuthUrl('javascript:alert(1)'), false)
  assert.equal(isAllowedAuthUrl('not a url'), false)
})

test('identity redirect matching requires exact https chromiumapp origin without port', () => {
  const id = 'fcoeoabgfenejglbffodgkkbkcdhcgfn'
  assert.equal(isAuthRedirectMatch(`https://${id}.chromiumapp.org/cb?code=123#state=ok`, id), true)
  assert.equal(isAuthRedirectMatch(`http://${id}.chromiumapp.org/cb`, id), false)
  assert.equal(isAuthRedirectMatch(`https://${id}.chromiumapp.org:8443/cb`, id), false)
  assert.equal(isAuthRedirectMatch(`https://evil.${id}.chromiumapp.org/cb`, id), false)
  assert.equal(isAuthRedirectMatch('https://example.com/cb', id), false)
})

test('identity non-interactive timeout clamps invalid and out-of-range values', () => {
  assert.equal(clampNonInteractiveTimeout(undefined), 10_000)
  assert.equal(clampNonInteractiveTimeout(Number.NaN), 10_000)
  assert.equal(clampNonInteractiveTimeout(50), 1_000)
  assert.equal(clampNonInteractiveTimeout(5_432.6), 5_433)
  assert.equal(clampNonInteractiveTimeout(999_999), 30_000)
})
