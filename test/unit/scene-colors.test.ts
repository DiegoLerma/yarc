import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { SCENES, skyAndHorizon } from '../../src/shared/scene-colors.ts'

const TOKENS = readFileSync(new URL('../../src/renderer/src/tokens.css', import.meta.url), 'utf8')

const tokenIn = (css: string, name: string): string => {
  const value = new RegExp(`${name}: (.+);`).exec(css)![1]!
  return value.replace(/var\((--sea-[\w-]+)\)/, (_reference, seaToken: string) => tokenIn(TOKENS, seaToken))
}
const scenesInTokens = (selector: RegExp) =>
  Object.fromEntries([...TOKENS.matchAll(selector)].map(([, scene, rules]) => [scene, [tokenIn(rules!, '--scene-sky'), tokenIn(rules!, '--scene-horizon')]]))

test('an article is read in the same sky as its space, by day and by night', () => {
  assert.deepEqual(SCENES.day, scenesInTokens(/^:root\[data-scene='(\w+)'\] \{([^}]+)\}/gm))
  assert.deepEqual(SCENES.night, scenesInTokens(/^:root\[data-appearance='dark'\]\[data-scene='(\w+)'\] \{([^}]+)\}/gm))
})

test('a space without a background picture lends its own colours', () => {
  assert.deepEqual(skyAndHorizon({ color: '#ff8800', color2: '#ffcc00' }, true), ['#ff8800', '#ffcc00'])
  assert.deepEqual(skyAndHorizon({ color: '#ff8800' }, false), ['#ff8800', '#ff8800'])
  assert.deepEqual(skyAndHorizon({ color: '#ff8800', scene: 'photo' }, false), ['#ff8800', '#ff8800'])
})

test('a coast that looks the same at night keeps its light', () => {
  assert.deepEqual(skyAndHorizon({ color: '#ff8800', scene: 'vik' }, true), SCENES.day.vik)
})
