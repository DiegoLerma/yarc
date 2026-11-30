import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyMatrix, filterUrl, hexToRgb, inverseMatrix, lookMatrix } from '../../src/shared/bend-wash.ts'

const WHITE: [number, number, number] = [1, 1, 1]
const BLACK: [number, number, number] = [0, 0, 0]
const forest = { main: '#2f6b52', second: '#d9a441', amount: 1, flip: false, sparePhotos: true }
const near = (one: number[], other: number[], within = 0.001) => one.every((value, channel) => Math.abs(value - other[channel]) <= within)
const luma = ([red, green, blue]: number[]) => 0.2126 * red + 0.7152 * green + 0.0722 * blue

test('a look that leaves colours alone needs no filter', () => {
  assert.equal(lookMatrix({}), undefined)
  assert.equal(lookMatrix({ wash: { ...forest, amount: 0 }, brightness: 1, contrast: 1 }), undefined)
})

test('a full wash turns white into a tint of the main colour and black into a shade of the second', () => {
  const matrix = lookMatrix({ wash: forest })!
  const paper = applyMatrix(matrix, WHITE)
  const ink = applyMatrix(matrix, BLACK)
  const [mainRed, mainGreen, mainBlue] = hexToRgb(forest.main)
  assert.ok(luma(paper) > 0.85 && paper[1] > paper[0] && mainGreen > mainRed && mainGreen > mainBlue, 'white becomes a light green')
  assert.ok(luma(ink) < 0.2 && ink[0] > ink[2], 'black becomes a dark amber')
})

test('flipped, light pages go dark and dark text goes light', () => {
  const matrix = lookMatrix({ wash: { ...forest, amount: 0.6, flip: true } })!
  assert.ok(luma(applyMatrix(matrix, WHITE)) < 0.25)
  assert.ok(luma(applyMatrix(matrix, BLACK)) > 0.75)
})

test('half a wash sits halfway between the page’s colour and the washed one', () => {
  const full = applyMatrix(lookMatrix({ wash: forest })!, [1, 0, 0])
  const half = applyMatrix(lookMatrix({ wash: { ...forest, amount: 0.5 } })!, [1, 0, 0])
  assert.ok(near(half, [(1 + full[0]) / 2, full[1] / 2, full[2] / 2]))
})

test('brightness scales and contrast pivots on mid grey', () => {
  assert.ok(near(applyMatrix(lookMatrix({ brightness: 1.2 })!, [0.5, 0.25, 0]), [0.6, 0.3, 0]))
  assert.ok(near(applyMatrix(lookMatrix({ contrast: 1.5 })!, [0.5, 1, 0]), [0.5, 1.25, -0.25]))
})

test('the inverse gives a picture its own colours back', () => {
  const matrix = lookMatrix({ wash: { ...forest, amount: 0.62 }, brightness: 0.9, contrast: 1.08 })!
  const inverse = inverseMatrix(matrix)!
  for (const colour of [[0.9, 0.2, 0.4], [0.1, 0.8, 0.3], [1, 1, 1]] as [number, number, number][]) assert.ok(near(applyMatrix(inverse, applyMatrix(matrix, colour)), colour))
})

test('a full wash can’t be undone: every colour became one of a single line of colours', () => {
  assert.equal(inverseMatrix(lookMatrix({ wash: forest })!), undefined)
})

test('the filter is an SVG colour matrix in a data: URL', () => {
  const url = filterUrl({ rows: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], offset: [0.25, 0, 0] })
  assert.match(url, /^url\("data:image\/svg\+xml,[^"]+#wash"\)$/)
  assert.ok(decodeURIComponent(url).includes("values='1 0 0 0 0.25 0 1 0 0 0 0 0 1 0 0 0 0 0 1 0'"))
})
