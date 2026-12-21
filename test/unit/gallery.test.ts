import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COASTS, dailyCoast, galleryDay, galleryPicture, sharedChoice } from '../../src/shared/gallery.ts'
import { appearanceOf } from '../../src/shared/sea.ts'

test('a new coast arrives at six local time, including across midnight and the end of a year', () => {
  const yesterday = galleryDay(new Date(2026, 11, 31, 23, 59))
  assert.equal(galleryDay(new Date(2027, 0, 1, 5, 59)), yesterday)
  assert.equal(galleryDay(new Date(2027, 0, 1, 6)), yesterday + 1)
  assert.equal(galleryDay(new Date(2027, 0, 1, 15)), yesterday + 1)
})

test('daily shuffle visits every coast once in a round and never repeats across rounds', () => {
  const orders = new Set<string>()
  for (let round = 4000; round < 4200; round++) {
    const start = round * COASTS.length
    const coasts = COASTS.map((_, index) => dailyCoast(start + index))
    assert.equal(new Set(coasts).size, COASTS.length)
    assert.notEqual(coasts[0], dailyCoast(start - 1))
    orders.add(coasts.join())
    assert.equal(galleryPicture('daily', start), coasts[0])
    assert.equal(galleryPicture('seto', start), 'seto')
  }
  assert.ok(orders.size > 10)
})

test('the controls follow the chosen picture even when the sun is down', () => {
  const space = { background: 'gallery' } as const
  assert.equal(appearanceOf({ ...space, gallery: 'luz' }, false), 'dark')
  assert.equal(appearanceOf({ ...space, gallery: 'nordland' }, true), 'light')
  assert.equal(appearanceOf({ ...space, gallery: { local: 'photo', dark: true } }, false), 'dark')
  for (let day = 1; day <= 10; day++) {
    assert.equal(appearanceOf({ ...space, gallery: 'daily' }, false, day), dailyCoast(day) === 'luz' ? 'dark' : 'light')
  }
  assert.equal(sharedChoice('unknown'), undefined)
  assert.equal(sharedChoice({ local: 'photo', dark: false }), undefined)
  assert.equal(galleryPicture(undefined), 'seto')
})
