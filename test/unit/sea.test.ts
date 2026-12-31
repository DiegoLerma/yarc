import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appearanceOf, fireworksAt, HORIZON, seaAt, stillSea } from '../../src/shared/sea.ts'
import { clockText, dayOf, FIXED_DAY, sunDay } from '../../src/shared/sun.ts'
import { placeOfZone } from '../../src/shared/zone-places.ts'

const AMSTERDAM = placeOfZone('Europe/Amsterdam')!
const near = (hours: number, clock: string, minutes = 10) => assert.ok(Math.abs(hours * 60 - (Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3)))) <= minutes, `${clockText(hours)} is not near ${clock}`)

test("Amsterdam's sun rises late and sets early in December, and the other way round in June", () => {
  const winter = sunDay(new Date(2026, 11, 20), AMSTERDAM, 60)
  near(winter.sunrise, '08:46')
  near(winter.sunset, '16:29')
  assert.equal(winter.held, undefined)
  const summer = sunDay(new Date(2026, 5, 21), AMSTERDAM, 120)
  near(summer.sunrise, '05:18')
  near(summer.sunset, '22:00')
})

test('Tonga, a day ahead of the islands beside it, gets its own sunrise and sunset', () => {
  const summer = sunDay(new Date(2026, 11, 20), placeOfZone('Pacific/Tongatapu')!, 13 * 60)
  near(summer.sunrise, '05:57')
  near(summer.sunset, '19:16')
})

test('where the sun stays away or stays up, the day still has a dawn, a day and a dusk', () => {
  const farNorth: [number, number] = [78.2, placeOfZone('Europe/Oslo')![1]]
  assert.deepEqual(sunDay(new Date(2026, 11, 20), farNorth, 60), { sunrise: 9.5, sunset: 14.5, held: true })
  assert.deepEqual(sunDay(new Date(2026, 5, 21), farNorth, 120), { sunrise: 2, sunset: 22, held: true })
})

test('the day is the fixed one until the sun is followed, and for a time zone without a place', () => {
  const today = new Date(2026, 11, 20)
  assert.equal(dayOf(today, false, 'Europe/Amsterdam'), FIXED_DAY)
  assert.equal(dayOf(today, true, 'Etc/UTC'), FIXED_DAY)
  assert.notEqual(dayOf(today, true, 'Europe/Amsterdam'), FIXED_DAY)
  assert.ok(placeOfZone('Asia/Calcutta'), 'an older name Chromium still reports')
})

test('the sun is up between sunrise and sunset and under the waves at night, when the moon is up instead', () => {
  const noon = seaAt(13, FIXED_DAY)
  assert.deepEqual([noon.from, noon.to], ['day', 'day'])
  assert.equal(noon.sun!.centerX, 50)
  assert.ok(noon.sun!.centerY < 20 && noon.moon!.centerY > HORIZON)
  const midnight = seaAt(1, FIXED_DAY)
  assert.equal(midnight.from, 'night')
  assert.equal(midnight.stars, 1)
  assert.ok(midnight.moon!.centerY < 20 && midnight.sun!.centerY > HORIZON)
  assert.ok(seaAt(7.5, FIXED_DAY).sun!.centerX < 25, 'it rises on the left')
  assert.ok(seaAt(18.5, FIXED_DAY).sun!.centerX > 75, 'and sets on the right')
})

test('every minute of the day has a sea between two looks', () => {
  for (const day of [FIXED_DAY, { sunrise: 2, sunset: 22 }, { sunrise: 9.5, sunset: 14.5 }])
    for (let minute = 0; minute < 24 * 60; minute++) {
      const view = seaAt(minute / 60, day)
      assert.ok(view.blend >= 0 && view.blend <= 1 && view.stars >= 0 && view.stars <= 1, `${clockText(minute / 60)}: ${JSON.stringify(view)}`)
      const daylight = minute >= day.sunrise * 60 && minute < day.sunset * 60
      assert.ok(view.light && view.light.intensity >= 0 && view.light.intensity <= 1)
      assert.equal(view.light.source, daylight ? 'sun' : 'moon')
      const disc = view[view.light.source]
      assert.ok(disc && disc.centerX >= 13 && disc.centerX <= 87)
      const hidden = daylight ? view.moon : view.sun
      if (minute === day.sunrise * 60 || minute === day.sunset * 60) {
        assert.equal(disc.centerY, HORIZON)
        assert.equal(hidden!.centerY, HORIZON)
      } else {
        assert.ok(disc.centerY < HORIZON && hidden!.centerY > HORIZON)
      }
    }
})

test('the reflection fades at both horizons and stays bright across midnight', () => {
  const intensity = (hour: number) => seaAt(hour, FIXED_DAY).light!.intensity
  for (const crossing of [FIXED_DAY.sunrise, FIXED_DAY.sunset]) {
    assert.equal(intensity(crossing), 0)
    for (const side of [-1, 1]) {
      const near = intensity(crossing + side / 60)
      assert.ok(near > 0 && near < intensity(crossing + side / 6))
    }
  }
  assert.equal(intensity(0), 1)
  assert.equal(intensity(23 + 59 / 60), 1)
})

test('only Colour spaces override the browser theme, even after switching backgrounds', () => {
  for (const appearance of ['dark', 'light'] as const) {
    const theme = appearance === 'dark' ? 'light' : 'dark'
    assert.equal(appearanceOf({ appearance }, theme), appearance)
    assert.equal(appearanceOf({}, theme), theme)
    for (const background of ['sea', 'harbour', 'gallery'] as const) {
      assert.equal(appearanceOf({ appearance, background }, theme), theme)
      assert.equal(appearanceOf({ appearance, background }, 'system'), undefined)
    }
  }
  assert.equal(appearanceOf({}, 'system'), undefined)
})

test("the still seas show one moon at night, one sun at dawn and sunrise, and no constellations", () => {
  assert.deepEqual(stillSea('night').moon, { centerX: 81.4, centerY: 16, size: 64 })
  assert.equal(stillSea('night').sun, undefined)
  assert.deepEqual(stillSea('sunrise').sun, { centerX: 50, centerY: 55, size: 200 })
  assert.equal(stillSea('dawn').constellations, false)
  for (const time of ['night', 'dawn', 'sunrise'] as const) assert.equal(stillSea(time).light, undefined)
})

test('fireworks light every night of January and the one before it, only once it is dark, and calm down after three nights', () => {
  const fireworks = (year: number, month: number, date: number, hours: number) => fireworksAt(new Date(year, month - 1, date, hours), { hours, day: FIXED_DAY })
  assert.ok(fireworks(2026, 12, 31, 21) && fireworks(2027, 1, 1, 0) && fireworks(2027, 1, 1, 22) && fireworks(2027, 1, 31, 22) && fireworks(2027, 2, 1, 2))
  assert.ok(fireworks(2026, 12, 31, 21) === 'festive' && fireworks(2027, 1, 3, 2) === 'festive')
  assert.ok(fireworks(2027, 1, 3, 21) === 'calm' && fireworks(2027, 2, 1, 2) === 'calm')
  assert.ok(!fireworks(2026, 12, 31, 2) && !fireworks(2026, 12, 30, 22) && !fireworks(2027, 2, 1, 22))
  assert.ok(!fireworks(2026, 12, 31, 19) && !fireworks(2027, 1, 1, 12))
})
