import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { get } from 'node:http'
import { describe, test } from 'node:test'
import { OAuthSession, REDIRECT_PORT, signIn, type OAuthApp } from '../../src/main/sync/oauth.ts'
import { SignedOutError } from '../../src/main/sync/remote.ts'

const DRIVE: OAuthApp = { authorizeUrl: 'https://drive.test/authorize', tokenUrl: 'https://drive.test/token', clientId: 'yarc', scope: 'files' }
const FILES = 'https://drive.test/files'

const idTokenFor = (email: string) => `header.${Buffer.from(JSON.stringify({ email })).toString('base64url')}.signature`

/** What the user's browser does when the provider sends it back to YARC. */
const comeBack = (query: string) =>
  new Promise<string>((resolve, reject) => {
    get({ host: '127.0.0.1', port: REDIRECT_PORT, path: `/callback?${query}`, agent: false }, (response) => {
      let page = ''
      response.setEncoding('utf8')
      response.on('data', (piece) => (page += piece))
      response.on('end', () => resolve(page))
    }).on('error', reject)
  })

describe('signing in to a cloud drive', () => {
  test('the provider’s page opens, and coming back from it gives lasting access and the account’s email', async () => {
    let opened = new URL(DRIVE.authorizeUrl)
    let exchanged = new URLSearchParams()
    const provider: typeof fetch = async (_url, init) => {
      exchanged = init?.body as URLSearchParams
      return Response.json({ access_token: 'short-lived', refresh_token: 'lasting', id_token: idTokenFor('ada@example.com') })
    }
    const browser = (url: string) => {
      opened = new URL(url)
      void comeBack(`state=${opened.searchParams.get('state')}&code=one-time-code`)
    }

    assert.deepEqual(await signIn(DRIVE, browser, new AbortController().signal, provider), { refreshToken: 'lasting', email: 'ada@example.com' })
    assert.equal(opened.origin + opened.pathname, DRIVE.authorizeUrl)
    assert.equal(exchanged.get('code'), 'one-time-code')
    const proof = createHash('sha256').update(exchanged.get('code_verifier') ?? '').digest('base64url')
    assert.equal(proof, opened.searchParams.get('code_challenge'), 'only the app that started the sign-in can finish it')
  })

  test('saying no on the provider’s page ends the sign-in and says why', async () => {
    const browser = (url: string) => void comeBack(`state=${new URL(url).searchParams.get('state')}&error=access_denied`)
    await assert.rejects(signIn(DRIVE, browser, new AbortController().signal), /Access wasn’t given/)
  })

  test('a page that comes back from some other sign-in is turned away, and the real one still works', async () => {
    const provider: typeof fetch = async () => Response.json({ access_token: 'short-lived', refresh_token: 'lasting' })
    let strangersPage = ''
    const browser = async (url: string) => {
      strangersPage = await comeBack('state=someone-elses&code=stolen')
      void comeBack(`state=${new URL(url).searchParams.get('state')}&code=one-time-code`)
    }
    assert.equal((await signIn(DRIVE, (url) => void browser(url), new AbortController().signal, provider)).refreshToken, 'lasting')
    assert.match(strangersPage, /Nothing to see here/)
  })

  test('cancelling stops waiting for the browser', async () => {
    const waiting = new AbortController()
    await assert.rejects(signIn(DRIVE, () => waiting.abort(), waiting.signal), /Sign-in cancelled/)
  })
})

describe('staying signed in to a cloud drive', () => {
  /** A provider that hands out `access-1`, `access-2`… and a drive that answers with `answers` in turn. */
  function drive(answers: number[], tokens: (renewal: number) => object = (renewal) => ({ access_token: `access-${renewal}`, expires_in: 3600 })) {
    const sentWith: string[] = []
    let renewals = 0
    const network: typeof fetch = async (url, init) => {
      if (String(url) === DRIVE.tokenUrl) return Response.json(tokens(++renewals))
      sentWith.push((init?.headers as Record<string, string>).Authorization)
      return new Response('', { status: answers.shift() ?? 200 })
    }
    const saved: string[] = []
    return { session: new OAuthSession(DRIVE, 'lasting', (token) => void saved.push(token), network), sentWith, saved }
  }

  test('access is asked for once and used for the requests that follow', async () => {
    const { session, sentWith } = drive([200, 200])
    await session.fetch(FILES)
    await session.fetch(FILES)
    assert.deepEqual(sentWith, ['Bearer access-1', 'Bearer access-1'])
  })

  test('when the drive says the access ran out, it is renewed and the request sent again', async () => {
    const { session, sentWith } = drive([401, 200])
    assert.equal((await session.fetch(FILES)).status, 200)
    assert.deepEqual(sentWith, ['Bearer access-1', 'Bearer access-2'])
  })

  test('a drive that refuses renewed access too means YARC was signed out', async () => {
    const { session } = drive([401, 401])
    await assert.rejects(session.fetch(FILES), SignedOutError)
  })

  test('access taken away in the account’s settings means YARC was signed out', async () => {
    const { session } = drive([], () => ({ error: 'invalid_grant' }))
    await assert.rejects(session.fetch(FILES), SignedOutError)
  })

  test('a provider that replaces the lasting access hands the new one over to be saved', async () => {
    const { session, saved } = drive([200], () => ({ access_token: 'access', refresh_token: 'lasting-2' }))
    await session.fetch(FILES)
    assert.deepEqual(saved, ['lasting-2'])
  })
})
