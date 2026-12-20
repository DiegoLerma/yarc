import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ActiveTabGrants, hasAllUrlsPermission } from '../../src/main/net/extension-capture-policy.ts'

test('all-urls permission check accepts <all_urls>, *://*/*, and http+https wildcards, and rejects narrow hosts', () => {
  assert.equal(hasAllUrlsPermission(['<all_urls>']), true)
  assert.equal(hasAllUrlsPermission([' *://*/* ']), true)
  assert.equal(hasAllUrlsPermission(['http://*/*', 'https://*/*']), true)
  assert.equal(hasAllUrlsPermission(['https://*/*']), false)
  assert.equal(hasAllUrlsPermission(['http://127.0.0.1/*']), false)
  assert.equal(hasAllUrlsPermission(['https://*.example.com/*']), false)
  assert.equal(hasAllUrlsPermission([]), false)
})

test('temporary activeTab grants match only the granted web origin and clear on navigation or extension unload', () => {
  const grants = new ActiveTabGrants()
  assert.equal(grants.grant('ext-a', 10, 'yarc://ui/'), false)
  assert.equal(grants.grant('ext-a', 10, 'https://example.com/a'), true)
  assert.equal(grants.has('ext-a', 10, 'https://example.com/b'), true)
  assert.equal(grants.has('ext-a', 10, 'https://other.example/a'), false)
  assert.equal(grants.has('ext-b', 10, 'https://example.com/a'), false)

  grants.clearTab(10)
  assert.equal(grants.has('ext-a', 10, 'https://example.com/a'), false)

  assert.equal(grants.grant('ext-a', 11, 'http://127.0.0.1:4000/page'), true)
  assert.equal(grants.grant('ext-b', 11, 'http://127.0.0.1:4000/page'), true)
  grants.clearExtension('ext-a')
  assert.equal(grants.has('ext-a', 11, 'http://127.0.0.1:4000/page'), false)
  assert.equal(grants.has('ext-b', 11, 'http://127.0.0.1:4000/page'), true)
})
