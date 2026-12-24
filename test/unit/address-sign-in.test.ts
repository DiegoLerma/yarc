import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readSignIn } from '../../src/main/core/address-sign-in.ts'
import { withoutSignIn } from '../../src/shared/url.ts'

test('the name and password in an address are read as they were meant, and leave it', () => {
  assert.deepEqual(readSignIn('https://bob:p%40ss%25@staging.example/plans'), { site: 'https://staging.example', name: 'bob', password: 'p@ss%' })
  assert.equal(withoutSignIn('https://bob:p%40ss%25@staging.example/plans?day=1#top'), 'https://staging.example/plans?day=1#top')
  assert.equal(withoutSignIn('https:bob:a@b@staging.example/'), 'https://staging.example/')
  assert.equal(withoutSignIn('http://bob@nas:8080/'), 'http://nas:8080/')
})

test('an address without them, or of another program, stays letter for letter as it was', () => {
  for (const address of ['https://example.com/@bob:me', 'HTTPS://Example.com', 'ssh://bob@example.com', 'mailto:bob@example.com', 'not an address'])
    assert.equal(withoutSignIn(address), address)
})
