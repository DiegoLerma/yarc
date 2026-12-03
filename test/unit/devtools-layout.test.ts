import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEVTOOLS_HEIGHT, DEVTOOLS_WIDTH, devtoolsHeightWithin, devtoolsWidthWithin, dockedDevtoolsLayout } from '../../src/shared/devtools-layout.ts'

const right = (width: number) => ({ bottom: false, width, height: 320, splitPaneBar: 0 })
const below = (height: number, splitPaneBar = 0) => ({ bottom: true, width: 480, height, splitPaneBar })

test('docked DevTools take the right of the page area, under their bar, with a split gap before them', () => {
  const layout = dockedDevtoolsLayout({ x: 268, y: 8, width: 1200, height: 800 }, right(480))
  assert.deepEqual(layout.page, { x: 268, y: 8, width: 714, height: 800 })
  assert.deepEqual(layout.bar, { x: 988, y: 8, width: 480, height: 32 })
  assert.deepEqual(layout.devtools, { x: 988, y: 40, width: 480, height: 768 })
})

test('docked to the bottom, DevTools and their bar take the full width under the page, with a split gap above them', () => {
  const layout = dockedDevtoolsLayout({ x: 268, y: 8, width: 1200, height: 800 }, below(320))
  assert.deepEqual(layout.page, { x: 268, y: 8, width: 1200, height: 474 })
  assert.deepEqual(layout.bar, { x: 268, y: 488, width: 1200, height: 32 })
  assert.deepEqual(layout.devtools, { x: 268, y: 520, width: 1200, height: 288 })
})

test('DevTools keep the page at least 320px wide, and are never narrower than their minimum', () => {
  assert.equal(devtoolsWidthWithin(1000, 900), 674)
  assert.equal(devtoolsWidthWithin(1000, 100), DEVTOOLS_WIDTH.min)
  assert.equal(devtoolsWidthWithin(4000, 3000), DEVTOOLS_WIDTH.max)
  assert.equal(devtoolsWidthWithin(500, 480), DEVTOOLS_WIDTH.min)
})

test('DevTools below keep the page at least 200px tall, and are otherwise never shorter than their minimum', () => {
  assert.equal(devtoolsHeightWithin(800, 320, 0), 320)
  assert.equal(devtoolsHeightWithin(800, 700, 0), 594)
  assert.equal(devtoolsHeightWithin(800, 50, 0), DEVTOOLS_HEIGHT.min)
  assert.equal(devtoolsHeightWithin(4000, 3000, 0), DEVTOOLS_HEIGHT.max)
})

test('in a short pane, DevTools below give up their minimum height before the page gives up its own', () => {
  const layout = dockedDevtoolsLayout({ x: 0, y: 0, width: 800, height: 350 }, below(320))
  assert.equal(layout.page.height, 200)
  assert.equal(layout.bar.height + layout.devtools.height, 144)
})

test('in a split pane, the page keeps its 200px below the pane bar', () => {
  const layout = dockedDevtoolsLayout({ x: 0, y: 0, width: 800, height: 800 }, below(700, 32))
  assert.equal(layout.page.height - 32, 200)
})

test('in a split pane too short for the page and DevTools, the page gives up its 200px before DevTools give up their bar', () => {
  const layout = dockedDevtoolsLayout({ x: 0, y: 100, width: 800, height: 250 }, below(320, 32))
  assert.equal(layout.bar.height, 32)
  assert.equal(layout.devtools.y + layout.devtools.height, 350)
  assert.equal(layout.page.height, 250 - 6 - 32)
})

test('in a split pane barely taller than its own bar, docked DevTools still end inside it', () => {
  const layout = dockedDevtoolsLayout({ x: 0, y: 100, width: 800, height: 50 }, below(320, 32))
  assert.ok(layout.page.height >= 32)
  assert.ok(layout.bar.y >= layout.page.y + layout.page.height)
  assert.ok(layout.bar.y + layout.bar.height <= 150)
  assert.equal(layout.devtools.y, layout.bar.y + layout.bar.height)
  assert.ok(layout.devtools.y + layout.devtools.height <= 150)
})

test('in a content area too narrow for both, DevTools still end inside it', () => {
  const layout = dockedDevtoolsLayout({ x: 480, y: 8, width: 100, height: 600 }, right(480))
  assert.equal(layout.page.width, 0)
  assert.equal(layout.devtools.x + layout.devtools.width, 580)
})
