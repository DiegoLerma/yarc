import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fitsPhotoBudget } from '../../src/shared/photo-size.ts'
import { COASTS, dailyCoast, galleryDay, galleryPicture, sharedChoice } from '../../src/shared/gallery.ts'
import { appearanceOf, themeForSpace } from '../../src/shared/sea.ts'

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

test('panels take the colours of the picture that shows, and of the space when it is a personal photo', () => {
  const space = { color: '#7c6cf2', background: 'gallery' } as const
  assert.equal(themeForSpace({ ...space, gallery: 'amalfi' }, true).scene, 'amalfi')
  assert.equal(themeForSpace({ ...space, gallery: 'daily' }, false, 4000).scene, dailyCoast(4000))
  assert.equal(themeForSpace({ ...space, gallery: { local: 'mine', dark: true } }, false).scene, 'photo')
  assert.equal(themeForSpace({ color: '#7c6cf2' }, true).scene, undefined)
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

test('photo sizes are bounded before decoding PNG, WebP and JPEG pixels', () => {
  const fits = (hex: string) => {
    const data = Buffer.from(hex, 'hex')
    return fitsPhotoBudget(new DataView(data.buffer, data.byteOffset, data.length))
  }
  assert.ok(fits('89504e470d0a1a0a0000000d4948445200001f4000000fa0'))
  assert.ok(!fits('89504e470d0a1a0a0000000d4948445200001f4000000fa1'))
  assert.ok(fits('ffd8ffe100046162ffc2000b080100010003'))
  assert.ok(!fits('ffd8ffc0000b08ffffffff03'))
  assert.ok(!fits('ffd8ffe10000'))
  const webp = '524946460000000057454250'
  for (const kind of ['56503820', '5650384c', '56503858']) {
    assert.ok(fits(webp + kind + (kind === '56503858' ? '0000000000000000010000010000' : '0000000000000000000001000100')))
    assert.ok(!fits(webp + kind + '00000000ffffffffffffffffffff'))
  }
})
