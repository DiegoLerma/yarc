import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fleet, harbourAt, HEIGHT, POLARIS, skyHeight, sunScale, WIDTH } from '../../src/renderer/src/sea/harbour-clock.ts'
import { appearanceOf } from '../../src/shared/sea.ts'
import { commandBarPlace } from '../../src/shared/command-bar-place.ts'
import { FIXED_DAY } from '../../src/shared/sun.ts'

const at = (hours: number, date = 1) => harbourAt({ hours, day: FIXED_DAY }, date)

test('the open boats cast off in turn, leave the bay and moor by sunset', () => {
  const ships = (hour: number) => fleet(at(hour))
  assert.equal(ships(7).length, 3)
  assert.ok(ships(7).every((boat) => !boat.wake))
  assert.ok(ships(7.2).some((boat) => boat.wake) && ships(7.2).some((boat) => !boat.wake))
  assert.ok(ships(8).every((boat) => boat.wake > 0 && !boat.facingLeft))
  assert.ok(ships(8)[0].left > ships(7.5)[0].left)
  assert.ok(ships(8)[0].scale < ships(7.5)[0].scale)
  assert.deepEqual(ships(13), [])
  assert.ok(ships(17)[0].left > ships(18)[0].left)
  assert.ok(ships(18).every((boat) => boat.wake > 0 && boat.facingLeft))
  assert.ok(at(18).birds && at(18).evening)
  assert.equal(at(19).birds, false)
  assert.deepEqual(ships(19), ships(7))
  assert.ok(ships(19).every((boat) => !boat.wake))
  assert.notEqual(ships(19)[0].waterline, ships(1)[0].waterline)
})

test('returning to the same time yields the same harbour, with small differences between days', () => {
  assert.deepEqual(fleet(at(8, 2)), fleet(at(8, 2)))
  assert.notDeepEqual(fleet(at(8, 2)), fleet(at(8, 3)))
  assert.deepEqual(fleet(at(13, 5)).map((boat) => boat.wake), [0])
  assert.ok(at(22).lightX > at(1).lightX && at(1).lightX > at(4).lightX)
  assert.ok(at(21).lightY > at(1).lightY)
})

test('the North Star appears before the crescent, stays through the night and fades at dawn', () => {
  const dusk = at(19)
  assert.equal(at(18).polaris, 0)
  assert.ok(at(18.1).polaris > 0)
  assert.equal(at(18.1).moon, 0)
  assert.ok(at(18.5).polaris > 0 && at(18.5).polaris < dusk.polaris)
  assert.equal(at(20).polaris, 1)
  assert.equal(at(0).polaris, 1)
  assert.equal(at(6).polaris, 1)
  assert.ok(at(6.75).polaris > 0 && at(6.75).polaris < 1)
  assert.equal(at(7).polaris, 0)
  assert.equal(dusk.moon, 1)
  assert.equal(dusk.solar, 0)
  assert.ok(Math.abs(at(19 - 1 / 60).moonX - dusk.moonX) < 1)
  assert.ok(Math.abs(at(19 - 1 / 60).moonY - dusk.moonY) < 1)
})

test('the crescent lights the water all night, then fades before the sun appears', () => {
  for (let minute = 20 * 60; minute <= 30 * 60; minute++) {
    const view = at(minute / 60 % 24)
    assert.ok(view.moon > 0.9)
    assert.equal(view.solar, 0)
    assert.ok(view.brightness > 0.6)
  }
  assert.ok(at(6.5).moon < at(6).moon)
  assert.equal(at(7).moon, 0)
  assert.equal(at(7).solar, 1)
})

test('the sun comes up gradually and is behind the hills before it fades', () => {
  const hillTops = 600
  const topOfTheSun = (hours: number) => at(hours).lightY - 84 * sunScale(at(hours))
  assert.equal(at(7).sunDisc, 0)
  assert.ok(at(7.15).sunDisc > 0 && at(7.15).sunDisc < 1)
  assert.equal(at(8).sunDisc, 1)
  assert.equal(at(17.75).sunDisc, 1)
  assert.ok(topOfTheSun(17) < hillTops)
  for (let minute = 17 * 60 + 46; minute < 19 * 60; minute++) assert.ok(at(minute / 60).sunDisc < 1 && topOfTheSun(minute / 60) > hillTops)
})

test('the moored boats and text switch colours as dawn and dusk take over', () => {
  assert.equal(at(6).nightArt, true)
  assert.equal(at(6.5).nightArt, false)
  assert.equal(at(18.5).nightArt, false)
  assert.equal(at(19).nightArt, true)
})

test('the disc clears the search field with the sidebar on either side or hidden', () => {
  for (const width of [890, 930, 1380, 1586, 1920, 2400]) {
    const size = { width, height: 1240 }
    for (const [left, right] of [[260, 0], [0, 260], [0, 0]]) {
      const content = { ...size, width: width - left - right, x: left, y: 0 }
      const bar = commandBarPlace({ size, content })
      for (let minute = 0; minute < 1440; minute += 5) {
        const view = at(minute / 60)
        const centerX = view.lightX / WIDTH * content.width
        const centerY = skyHeight(view, content.width - bar.x - bar.width, content.width) / HEIGHT * size.height
        const radius = (view.sunIsUp ? 84 * sunScale(view) : 42) * Math.min(content.width / WIDTH, size.height / HEIGHT)
        assert.ok(centerY + radius < bar.y || centerX + radius < bar.x || centerX - radius > bar.x + bar.width)
      }
    }
  }
})

test('Harbour follows the sunrise and sunset of the space, even on the shortest day and night', () => {
  for (const day of [FIXED_DAY, { sunrise: 7.10889, sunset: 18.06778 }, { sunrise: 2, sunset: 22 }, { sunrise: 9.5, sunset: 14.5 }]) {
    for (let minute = 0; minute < 1440; minute++) {
      const clock = { day, hours: minute / 60 }
      const view = harbourAt(clock, 1)
      assert.equal(view.sunIsUp, clock.hours >= day.sunrise && clock.hours < day.sunset)
      if (!view.sunIsUp) assert.ok(view.polaris > 0)
      if (view.moon) {
        assert.ok(view.polaris > 0)
        assert.ok(POLARIS.x - view.moonX > 100)
        assert.ok(view.moonY + 28 < HEIGHT * 0.35)
        assert.equal(view.solar * view.sunDisc, 0)
      }
      assert.ok(view.brightness >= 0 && view.brightness <= 1)
      if (!view.sunIsUp) assert.equal(view.lightX, view.moonX)
      assert.equal(appearanceOf({ background: 'harbour' }, !view.sunIsUp), view.sunIsUp ? 'light' : 'dark')
      assert.ok(view.plates.length <= 2 && view.plates[0].opacity === 1)
      assert.ok(view.plates.every(({ opacity }) => opacity > 0 && opacity <= 1))
      for (const boat of fleet(view)) {
        assert.ok(boat.left > 0 && boat.left < WIDTH && boat.waterline > view.horizon && boat.waterline < HEIGHT)
        if (!view.sunIsUp) assert.equal(boat.wake, 0)
      }
    }
  }
})

test('The lantern goes out with the neighbours and the last house goes dark before dawn', () => {
  const lights = (minute: number) => {
    const { neighbours, home, lantern } = at(minute / 60)
    return [neighbours, home, lantern]
  }
  assert.deepEqual(lights(18 * 60 + 40), [0, 0, 0])
  assert.deepEqual(lights(19 * 60 + 5), [1, 1, 1])
  assert.deepEqual(lights(1439), lights(0))
  assert.deepEqual(lights(40), [1, 1, 1])
  assert.deepEqual(lights(45), [0, 1, 0])
  assert.deepEqual(lights(145), [0, 1, 0])
  assert.deepEqual(lights(150), [0, 0, 0])
  for (const day of [FIXED_DAY, { sunrise: 2, sunset: 22 }, { sunrise: 9.5, sunset: 14.5 }]) {
    for (let minute = 0; minute < 1440; minute++) {
      const view = harbourAt({ hours: minute / 60, day }, 1)
      assert.ok(view.captain === 'watch' || view.captain === 'rest')
      if (view.lantern) assert.ok(view.plates.every(plate => plate.name === 'sunset' || plate.name === 'night'))
      if (minute >= 150 && minute <= day.sunset * 60 - 20) assert.equal(view.lantern + view.home + view.neighbours, 0)
    }
  }
})

test('Captain watches the departures and returns, then rests at the same berth', () => {
  assert.equal(at(7.6).captain, 'watch')
  assert.equal(at(13).captain, 'rest')
  assert.equal(at(18).captain, 'watch')
  assert.equal(at(19).captain, 'rest')
  assert.equal(at(1).captain, 'rest')
  assert.equal(at(6.5).captain, 'rest')
  for (const day of [1, 2, 3, 5]) {
    for (let minute = 0; minute < 1440; minute++) {
      const boats = fleet(at(minute / 60, day))
      for (const [index, boat] of boats.entries()) {
        for (const other of boats.slice(index + 1)) {
          const gap = Math.abs(boat.left - other.left)
          const depth = Math.abs(boat.waterline - other.waterline)
          const front = boat.waterline > other.waterline ? boat : other
          assert.ok(gap > 78 * (boat.scale + other.scale) || depth > 30 * front.scale)
        }
      }
    }
  }
})
