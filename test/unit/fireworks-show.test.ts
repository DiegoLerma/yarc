import assert from 'node:assert/strict'
import { test } from 'node:test'
import { burstSecond, goesUp, lastSecond, rocketOf, sparkAt, TURN_SECONDS } from '../../src/renderer/src/sea/fireworks-show.ts'

const rockets = Array.from({ length: 200 }, (_unused, turn) => rocketOf(turn))

test('one firework is out before the next goes up, with a dark sky between them', () => {
  assert.ok(rockets.every((rocket) => lastSecond(rocket) < TURN_SECONDS - 1))
})

test('on calm nights about one firework a minute goes up, each in another shape than the last', () => {
  const calm = rockets.filter((_rocket, turn) => goesUp(turn, 'calm'))
  assert.equal(Math.round((rockets.length * TURN_SECONDS) / calm.length / 60), 1)
  assert.ok(calm.every((rocket, index) => !index || rocket.life !== calm[index - 1].life))
  assert.ok(rockets.every((_rocket, turn) => goesUp(turn, 'festive')))
})

test('every window draws the same firework, and the next one looks different', () => {
  assert.deepEqual(rocketOf(7), rocketOf(7))
  assert.notDeepEqual(rocketOf(7).flying, rocketOf(11).flying)
})

test('a firework has at least three colors and is not a circle', () => {
  for (const rocket of rockets) {
    assert.ok(new Set(rocket.flying.map((spark) => spark.hue)).size >= 3)
    const reaches = rocket.flying.map((spark) => sparkAt(spark, rocket.gravity, 1)).map(({ x, y }) => Math.hypot(x, y))
    assert.ok(Math.max(...reaches) > 2 * Math.min(...reaches))
  }
})

test('sparks fly out and then sink', () => {
  for (const rocket of rockets) {
    const [spark] = rocket.flying
    assert.ok(burstSecond(rocket) > 1)
    assert.ok(sparkAt(spark, rocket.gravity, 4).y > sparkAt(spark, rocket.gravity, 3).y)
  }
})
