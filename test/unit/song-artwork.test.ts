import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Session } from 'electron'
import { songArtwork } from '../../src/main/net/song-artwork.ts'

const PAGE = 'https://radio.example/now'
const PICTURE = 'https://pictures.example/low-water.jpg'

/** Answers every request with `answer`, and keeps what was asked. */
function sessionAnswering(answer: () => Response) {
  const asked: { url: string; options: RequestInit }[] = []
  const session = {
    fetch: async (url: string, options: RequestInit) => {
      asked.push({ url, options })
      return answer()
    }
  } as unknown as Session
  return { session, asked }
}

const pictureOf = (bytes: number, type = 'image/jpeg') => () => new Response(new Uint8Array(bytes), { headers: { 'content-type': type } })

test('a song’s picture is asked for without cookies or a referrer, and not from wherever its address leads on to', async () => {
  const { session, asked } = sessionAnswering(pictureOf(3))

  assert.equal(await songArtwork(session, PICTURE, PAGE), 'data:image/jpeg;base64,AAAA')
  const { credentials, referrerPolicy, redirect } = asked[0].options
  assert.deepEqual({ credentials, referrerPolicy, redirect }, { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' })
})

test('a picture without https is only asked for on the page’s own site', async () => {
  const { session, asked } = sessionAnswering(pictureOf(3))
  const page = 'http://localhost:8000/player'

  assert.equal(await songArtwork(session, 'http://192.168.1.1/picture.jpg', page), undefined)
  assert.equal(await songArtwork(session, 'file:///C:/picture.jpg', 'file:///C:/player.html'), undefined)
  assert.deepEqual(asked, [])
  assert.ok(await songArtwork(session, 'http://localhost:8000/picture.jpg', page))
})

test('a picture that is too large is left out, and not read to its end', async () => {
  let partsRead = 0
  const endless = () => new Response(new ReadableStream({ pull: (controller) => void (partsRead++, controller.enqueue(new Uint8Array(10_000))) }), { headers: { 'content-type': 'image/png' } })

  const { session, asked } = sessionAnswering(endless)

  assert.equal(await songArtwork(session, PICTURE, PAGE), undefined)
  assert.ok(partsRead < 12, `${partsRead} parts were read`)
  assert.ok(asked[0].options.signal?.aborted, 'the rest is not sent')
})

test('an answer that isn’t a picture, an error and no answer at all leave the picture out', async () => {
  const failing = () => {
    throw new Error('offline')
  }
  for (const answer of [pictureOf(3, 'text/html'), pictureOf(3, 'image/png,<svg>'), () => new Response('gone', { status: 404, headers: { 'content-type': 'image/png' } }), failing])
    assert.equal(await songArtwork(sessionAnswering(answer).session, PICTURE, PAGE), undefined)
})
