import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validSettingsPatch } from '../../src/shared/settings.ts'
import type { Settings } from '../../src/shared/types.ts'

const current = { theme: 'system', appIcon: 'dynamic', reduceMotion: false, searchEngine: 'google', archiveAfterHours: 12, adblock: true, adblockAllowlist: [] } as unknown as Settings

test('a settings change keeps the settings that exist, with the type they already have', () => {
  assert.deepEqual(validSettingsPatch(current, { archiveAfterHours: 24, adblock: false, reduceMotion: true, madeUp: 1 }, true), {
    archiveAfterHours: 24,
    adblock: false,
    reduceMotion: true
  })
  assert.deepEqual(validSettingsPatch(current, { archiveAfterHours: '24', adblock: 'no', reduceMotion: 'yes' }, true), {})
})

test('a settings change drops numbers that are not finite and lists that are not all text', () => {
  assert.deepEqual(validSettingsPatch(current, { archiveAfterHours: Infinity, adblockAllowlist: ['a.com', 2] }, true), {})
  assert.deepEqual(validSettingsPatch(current, { adblockAllowlist: ['a.com'] }, true), { adblockAllowlist: ['a.com'] })
})

test('the text in the reader stays between its smallest and its largest size', () => {
  const reading = { ...current, readerTextSize: 19 }
  assert.deepEqual(validSettingsPatch(reading, { readerTextSize: 24 }, true), { readerTextSize: 24 })
  assert.deepEqual(validSettingsPatch(reading, { readerTextSize: 400 }, true), {})
  assert.deepEqual(validSettingsPatch(reading, { readerTextSize: 2 }, true), {})
})

test('the theme, app icon and search engine take only the values YARC knows', () => {
  assert.deepEqual(validSettingsPatch(current, { theme: 'dark', appIcon: 'classic', searchEngine: 'duckduckgo' }, true), {
    theme: 'dark',
    appIcon: 'classic',
    searchEngine: 'duckduckgo'
  })
  assert.deepEqual(validSettingsPatch(current, { theme: 'pink', appIcon: 'neon', searchEngine: 'altavista' }, true), {})
})

test('a settings change that is not an object changes nothing', () => {
  assert.deepEqual(validSettingsPatch(current, null, true), {})
  assert.deepEqual(validSettingsPatch(current, 'theme', true), {})
})
