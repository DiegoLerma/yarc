import type { Rectangle, View } from 'electron'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { PageSlide } from '../../src/main/core/page-slide.ts'
import { SIDEBAR_SLIDE_MS } from '../../src/shared/sidebar-geometry.ts'

const BESIDE_SIDEBAR = { x: 260, y: 40, width: 1000, height: 700 }
const OVER_SIDEBAR = { x: 10, y: 40, width: 1250, height: 700 }

function page(bounds: Rectangle) {
  const places = [bounds]
  const view = { getBounds: () => places.at(-1)!, setBounds: (place: Rectangle) => places.push(place) }
  return { view: view as unknown as View, places }
}

function slide(context: TestContext, from: Rectangle, to: Rectangle, distance = 250) {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let clock = 0
  context.mock.method(performance, 'now', () => clock)
  const { view, places } = page(from)
  let arrivedAt: number | undefined
  const pageSlide = new PageSlide([{ view, rect: to }], { distance, ended: () => (arrivedAt = clock) })
  const pass = (duration: number): void => {
    for (let passed = 0; passed < duration; passed++) {
      clock++
      context.mock.timers.tick(1)
    }
  }
  return { pageSlide, places, pass, arrivedAt: () => arrivedAt }
}

test('a page that gets wider has its new width before it moves, and moves one way only', (context) => {
  const { pageSlide, places, pass } = slide(context, BESIDE_SIDEBAR, OVER_SIDEBAR)

  pageSlide.start()
  pass(SIDEBAR_SLIDE_MS)

  assert.deepEqual(places[1], { ...OVER_SIDEBAR, x: BESIDE_SIDEBAR.x })
  assert.ok(places.slice(1).every(({ width }) => width === OVER_SIDEBAR.width))
  assert.deepEqual(places.map(({ x }) => x), places.map(({ x }) => x).sort((first, second) => second - first))
  assert.ok(new Set(places.map(({ x }) => x)).size > 10)
  assert.deepEqual(places.at(-1), OVER_SIDEBAR)
})

test('a page that gets narrower keeps its width until it has arrived', (context) => {
  const { pageSlide, places, pass } = slide(context, OVER_SIDEBAR, BESIDE_SIDEBAR)

  pageSlide.start()
  pass(SIDEBAR_SLIDE_MS)

  assert.ok(places.slice(0, -1).every(({ width }) => width === OVER_SIDEBAR.width))
  assert.deepEqual(places.at(-1), BESIDE_SIDEBAR)
})

test('the page waits for the sidebar to be drawn, and goes without it if that takes too long', (context) => {
  const { places, pass, arrivedAt } = slide(context, OVER_SIDEBAR, BESIDE_SIDEBAR)

  pass(90)
  assert.ok(places.every(({ x }) => x === OVER_SIDEBAR.x))

  pass(20 + SIDEBAR_SLIDE_MS)
  assert.equal(arrivedAt(), 100 + SIDEBAR_SLIDE_MS)
})

test('a page turned round halfway is back in half the time', (context) => {
  const { pageSlide, pass, arrivedAt } = slide(context, { ...OVER_SIDEBAR, x: 135 }, OVER_SIDEBAR)

  pageSlide.start()
  pass(SIDEBAR_SLIDE_MS)

  assert.equal(arrivedAt(), SIDEBAR_SLIDE_MS / 2)
})

test('without movement the page changes place and size at once, when the sidebar has been drawn', (context) => {
  const { pageSlide, places, arrivedAt } = slide(context, OVER_SIDEBAR, BESIDE_SIDEBAR, 0)
  assert.equal(places.length, 1)

  pageSlide.start()

  assert.deepEqual(places, [OVER_SIDEBAR, BESIDE_SIDEBAR])
  assert.equal(arrivedAt(), 0)
})

test('the pages take as long as what moves with them in the window', () => {
  const tokens = readFileSync('src/renderer/src/tokens.css', 'utf8')

  assert.equal(Number(tokens.match(/--duration-slide: ([\d.]+)s/)?.[1]) * 1000, SIDEBAR_SLIDE_MS)
})
