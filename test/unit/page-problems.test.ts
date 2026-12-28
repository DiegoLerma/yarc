import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { emptyAnswerProblem, problemOfFailedLoad, problemText, type PageProblem } from '../../src/shared/page-problems.ts'

const buttonsOn = (problem: PageProblem, canGoBack?: boolean) => problemText(problem, canGoBack).buttons.map((button) => button.label)

const shownFor = (errorCode: number, chromiumsName: string, url = 'https://www.example.com/news') => {
  const problem = problemOfFailedLoad(errorCode, chromiumsName, url)
  return problem && { ...problemText(problem), code: problem.code }
}

describe('what a tab says when its page doesn’t show', () => {
  test('a site whose name leads nowhere: check the address', () => {
    assert.deepEqual(shownFor(-105, 'ERR_NAME_NOT_RESOLVED'), { title: 'Can’t find example.com', advice: 'Check the address for a typo.', buttons: [{ label: 'Try Again', step: 'reload' }], code: 'ERR_NAME_NOT_RESOLVED' })
  })

  test('an address that can’t be an address reads the same, without a site to name', () => {
    assert.equal(shownFor(-300, 'ERR_INVALID_URL', 'https://[')?.title, 'Can’t find the site')
  })

  test('a site that refuses, drops or never answers the connection can’t be reached', () => {
    for (const [errorCode, name] of [[-102, 'ERR_CONNECTION_REFUSED'], [-101, 'ERR_CONNECTION_RESET'], [-118, 'ERR_CONNECTION_TIMED_OUT'], [-324, 'ERR_EMPTY_RESPONSE']] as const)
      assert.equal(shownFor(errorCode, name)?.title, 'Can’t reach example.com')
  })

  test('a site typed without https:// that doesn’t answer over https can be opened without, any other one can’t', () => {
    const typed = (errorCode: number) => problemOfFailedLoad(errorCode, '', 'https://example.com', undefined, true)!
    for (const errorCode of [-102, -107, -118]) {
      assert.equal(problemText(typed(errorCode)).title, 'Can’t open example.com privately')
      assert.deepEqual(buttonsOn(typed(errorCode)), ['Try Again', 'Open Without Encryption'])
      assert.deepEqual(buttonsOn(problemOfFailedLoad(errorCode, '', 'https://example.com')!), ['Try Again'])
    }
  })

  test('without https is no answer to a name that leads nowhere, a bad certificate or no connection', () => {
    for (const errorCode of [-105, -201, -106]) assert.ok(!buttonsOn(problemOfFailedLoad(errorCode, '', 'https://example.com', undefined, true)!).includes('Open Without Encryption'))
  })

  test('without a connection it says you’re offline, not that the site is down', () => {
    assert.equal(shownFor(-106, 'ERR_INTERNET_DISCONNECTED')?.title, 'You’re offline')
  })

  test('a site with a bad certificate isn’t opened, and the tab says it isn’t safe', () => {
    for (const [errorCode, name] of [[-200, 'ERR_CERT_COMMON_NAME_INVALID'], [-201, 'ERR_CERT_DATE_INVALID'], [-202, 'ERR_CERT_AUTHORITY_INVALID']] as const)
      assert.equal(shownFor(errorCode, name)?.title, 'example.com isn’t safe to open')
  })

  test('a page fails for want of a connection only when the connection was gone, not when the site was', () => {
    for (const errorCode of [-106, -21, -331]) assert.ok(problemOfFailedLoad(errorCode, '', 'https://example.com')?.connectionLostAt)
    for (const errorCode of [-102, -105, -202]) assert.equal(problemOfFailedLoad(errorCode, '', 'https://example.com')?.connectionLostAt, undefined)
  })

  test('a name that doesn’t resolve right after the connection is back is still the connection’s fault, another site’s name isn’t', () => {
    const offline = problemOfFailedLoad(-106, '', 'https://example.com/news')
    assert.ok(problemOfFailedLoad(-105, '', 'https://example.com/news', offline)?.connectionLostAt)
    assert.equal(problemOfFailedLoad(-105, '', 'https://exmaple.com', offline)?.connectionLostAt, undefined)
    assert.equal(problemOfFailedLoad(-102, '', 'https://example.com/news', offline)?.connectionLostAt, undefined)
  })

  test('a site with a bad certificate leads with the way out: back, or closing a tab with nothing to go back to', () => {
    const refused: PageProblem = { kind: 'certificate', host: 'example.com', refusedCertificate: 'example.com|1234' }
    assert.deepEqual(buttonsOn(refused, true), ['Go Back', 'Open Anyway'])
    assert.deepEqual(buttonsOn(refused, false), ['Close Tab', 'Open Anyway'])
    assert.deepEqual(buttonsOn({ ...refused, refusedCertificate: undefined }, true), ['Go Back'])
  })

  test('an error without a page says whether the page or the site is the problem, with the site’s own code', () => {
    const shown = (status: number) => {
      const problem = emptyAnswerProblem(status, 'https://example.com/old')
      return [problemText(problem).title, problem.code]
    }
    assert.deepEqual(shown(404), ['This page isn’t there', 'HTTP 404'])
    assert.deepEqual(shown(410), ['This page isn’t there', 'HTTP 410'])
    assert.deepEqual(shown(403), ['The site didn’t send this page', 'HTTP 403'])
    assert.deepEqual(shown(500), ['The site has a problem', 'HTTP 500'])
    assert.deepEqual(shown(503), ['The site has a problem', 'HTTP 503'])
  })

  test('a site that keeps redirecting says so', () => {
    assert.equal(shownFor(-310, 'ERR_TOO_MANY_REDIRECTS')?.title, 'example.com sent the page in circles')
  })

  test('a load that was stopped on purpose is not a problem', () => {
    assert.equal(shownFor(-3, 'ERR_ABORTED'), undefined)
  })

  test('a failure YARC has no words for still says the page didn’t load, with Chromium’s name for it', () => {
    assert.deepEqual(shownFor(-999, 'ERR_SOMETHING_NEW'), { title: 'This page didn’t load', advice: 'Try again in a moment.', buttons: [{ label: 'Try Again', step: 'reload' }], code: 'ERR_SOMETHING_NEW' })
  })

  test('a page that crashed offers to reload it', () => {
    assert.deepEqual(problemText({ kind: 'crashed', host: 'example.com' }), { title: 'This page stopped working', advice: 'Reload it to start again.', buttons: [{ label: 'Reload', step: 'reload' }] })
  })

  test('a page that doesn’t respond is named by its site and can be reloaded or waited for', () => {
    assert.equal(problemText({ kind: 'unresponsive', host: 'taskly.test' }).title, 'taskly.test isn’t responding')
    assert.equal(problemText({ kind: 'unresponsive', host: '' }).title, 'This page isn’t responding')
    assert.deepEqual(buttonsOn({ kind: 'unresponsive', host: 'taskly.test' }), ['Reload', 'Wait'])
  })
})
