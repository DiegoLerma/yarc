import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { closingIncognitoWhileDownloading, quittingWhileDownloading } from '../../src/main/features/download-questions.ts'

const running = (name: string, changes: { goesOn?: boolean; incognito?: boolean } = {}) => ({ name, goesOn: true, incognito: false, ...changes })

describe('the question before downloads stop', () => {
  test('says what is true for the files that run', () => {
    const detail = (...files: ReturnType<typeof running>[]) => quittingWhileDownloading(files).detail
    assert.equal(detail(running('film.mp4')), 'It goes on when you open YARC again.')
    assert.equal(detail(running('film.mp4'), running('map.zip')), 'They go on when you open YARC again.')
    assert.equal(detail(running('film.mp4', { goesOn: false })), 'This site can’t continue a download, so it would have to start again.')
    assert.equal(detail(running('film.mp4', { goesOn: false, incognito: true })), 'It stops if you quit now.')
    assert.equal(detail(running('film.mp4'), running('map.zip', { goesOn: false })), 'One of them can’t be continued later, and would have to start again.')
  })

  test('shortens a long name in the middle, so its beginning and its kind stay', () => {
    const { message } = closingIncognitoWhileDownloading([running(`Yearbook_${'of_the_old_harbour_'.repeat(8)}final_v12.zip`)])
    assert.match(message, /^Yearbook_of_the_.*….*final_v12\.zip is still downloading$/)
    assert.ok(message.length < 65, message)
  })
})
