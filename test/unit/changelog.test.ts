import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { changesSince, recentChanges, type Changelog } from '../../src/main/features/changelog.ts'

// 0.1.11 only had Dependabot bumps, so it has no entry; 0.1.12 has an empty one.
const changelog: Changelog = {
  changes: {
    '0.1.13': ['Add incognito windows'],
    '0.1.12': [],
    '0.1.10': ['Add split view by dragging', 'Import from Zen'],
    '0.1.9': ['Restyle Little Arc'],
    '0.1.8': ['Add Tab to Search']
  },
  thanks: { '0.1.10': ['ada'] }
}

const versions = (notes: { version: string }[]) => notes.map((n) => n.version)

describe("What's New lists the changes since the version the user last ran", () => {
  test('one release later: that release', () => {
    assert.deepEqual(changesSince(changelog, '0.1.9', '0.1.10'), [{ version: '0.1.10', changes: ['Add split view by dragging', 'Import from Zen'], thanks: ['ada'] }])
  })

  test('several releases skipped in one update: all of them, newest first', () => {
    assert.deepEqual(versions(changesSince(changelog, '0.1.8', '0.1.13')), ['0.1.13', '0.1.10', '0.1.9'])
  })

  test('versions are compared as numbers, not text', () => {
    assert.deepEqual(versions(changesSince(changelog, '0.1.9', '0.1.10')), ['0.1.10'])
  })

  test('versions without changes are left out', () => {
    assert.deepEqual(versions(changesSince(changelog, '0.1.10', '0.1.13')), ['0.1.13'])
  })

  test('nothing newer than the running version, even if the changelog has it', () => {
    assert.deepEqual(versions(changesSince(changelog, '0.1.8', '0.1.9')), ['0.1.9'])
  })

  test('a last-seen version the changelog never heard of still bounds the list', () => {
    assert.deepEqual(versions(changesSince(changelog, '0.1.9-beta.1', '0.1.10')), ['0.1.10', '0.1.9'])
    assert.deepEqual(versions(changesSince(changelog, '0.0.0-dev', '0.1.9')), ['0.1.9', '0.1.8'])
  })

  test('a running version the changelog never heard of (a local build) shows what came before it', () => {
    assert.deepEqual(versions(changesSince(changelog, '0.1.9', '0.1.11')), ['0.1.10'])
  })

  test('no last-seen version (state from before YARC remembered it): only the running version', () => {
    assert.deepEqual(versions(changesSince(changelog, undefined, '0.1.10')), ['0.1.10'])
    assert.deepEqual(changesSince(changelog, undefined, '0.1.11'), [])
  })

  test('an empty changelog has nothing to show', () => {
    assert.deepEqual(changesSince({ changes: {}, thanks: {} }, '0.1.8', '0.1.13'), [])
  })
})

describe('Opening What\'s New by hand shows the latest versions up to the running one', () => {
  test('newest first, without empty versions', () => {
    assert.deepEqual(versions(recentChanges(changelog, '0.1.13')), ['0.1.13', '0.1.10', '0.1.9', '0.1.8'])
  })

  test('limited to a few versions', () => {
    assert.deepEqual(versions(recentChanges(changelog, '0.1.13', 2)), ['0.1.13', '0.1.10'])
  })

  test('not versions newer than the running one', () => {
    assert.deepEqual(versions(recentChanges(changelog, '0.1.9')), ['0.1.9', '0.1.8'])
  })
})
