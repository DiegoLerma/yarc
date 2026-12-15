import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { problemOfFailedLoad, problemText } from '../../src/shared/page-problems.ts'

const shownFor = (errorCode: number, chromiumsName: string, url = 'https://www.example.com/news') => {
  const problem = problemOfFailedLoad(errorCode, chromiumsName, url)
  return problem && { ...problemText(problem), code: problem.code }
}

describe('what a tab says when its page doesn’t show', () => {
  test('a site whose name leads nowhere: check the address', () => {
    assert.deepEqual(shownFor(-105, 'ERR_NAME_NOT_RESOLVED'), { title: 'Can’t find example.com', advice: 'Check the address for a typo.', action: 'Try Again', code: 'ERR_NAME_NOT_RESOLVED' })
  })

  test('an address that can’t be an address reads the same, without a site to name', () => {
    assert.equal(shownFor(-300, 'ERR_INVALID_URL', 'https://[')?.title, 'Can’t find the site')
  })

  test('a site that refuses, drops or never answers the connection can’t be reached', () => {
    for (const [errorCode, name] of [[-102, 'ERR_CONNECTION_REFUSED'], [-101, 'ERR_CONNECTION_RESET'], [-118, 'ERR_CONNECTION_TIMED_OUT'], [-324, 'ERR_EMPTY_RESPONSE']] as const)
      assert.equal(shownFor(errorCode, name)?.title, 'Can’t reach example.com')
  })

  test('without a connection it says you’re offline, not that the site is down', () => {
    assert.equal(shownFor(-106, 'ERR_INTERNET_DISCONNECTED')?.title, 'You’re offline')
  })

  test('a site with a bad certificate isn’t opened, and the tab says it isn’t safe', () => {
    for (const [errorCode, name] of [[-200, 'ERR_CERT_COMMON_NAME_INVALID'], [-201, 'ERR_CERT_DATE_INVALID'], [-202, 'ERR_CERT_AUTHORITY_INVALID']] as const)
      assert.equal(shownFor(errorCode, name)?.title, 'example.com isn’t safe to open')
  })

  test('only a bad certificate offers to open the page anyway', () => {
    assert.equal(shownFor(-202, 'ERR_CERT_AUTHORITY_INVALID')?.openAnyway, 'Open Anyway')
    assert.equal(shownFor(-102, 'ERR_CONNECTION_REFUSED')?.openAnyway, undefined)
  })

  test('a site that keeps redirecting says so', () => {
    assert.equal(shownFor(-310, 'ERR_TOO_MANY_REDIRECTS')?.title, 'example.com sent the page in circles')
  })

  test('a load that was stopped on purpose is not a problem', () => {
    assert.equal(shownFor(-3, 'ERR_ABORTED'), undefined)
  })

  test('a failure YARC has no words for still says the page didn’t load, with Chromium’s name for it', () => {
    assert.deepEqual(shownFor(-999, 'ERR_SOMETHING_NEW'), { title: 'This page didn’t load', advice: 'Try again in a moment.', action: 'Try Again', code: 'ERR_SOMETHING_NEW' })
  })

  test('a page that crashed offers to reload it', () => {
    assert.deepEqual(problemText({ kind: 'crashed', host: 'example.com' }), { title: 'This page stopped working', advice: 'Reload it to start again.', action: 'Reload' })
  })
})
