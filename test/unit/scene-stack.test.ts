import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { endFade, showScene, type Scene } from '../../src/renderer/src/sea/scene-stack.ts'

const switchTo = (scenes: Scene<string>[], id: string | undefined, state?: 'loading') => showScene(scenes, id, `${id} as it looks now`, state)
const look = (scenes: Scene<string>[]) => scenes.map(({ id, state }) => (state ? `${id} ${state}` : id))
const harbour: Scene<string>[] = [{ id: 'harbour', picture: 'harbour as it looks now' }]

describe('the scene behind the window, from one space to another', () => {
  test('a new scene fades in over the old one, which goes once the new one covers it', () => {
    const during = switchTo(harbour, 'sea')

    assert.deepEqual(look(during), ['harbour', 'sea'])
    assert.deepEqual(look(endFade(during, during[1])), ['sea'])
  })

  test('on the way to a space with a color, the scene fades out and then goes', () => {
    const during = switchTo(harbour, undefined)

    assert.deepEqual(look(during), ['harbour leaving'])
    assert.deepEqual(endFade(during, during[0]), [])
  })

  test('going back halfway fades the newer scene out again instead of starting the old one over', () => {
    const back = switchTo(switchTo(harbour, 'sea'), 'harbour')

    assert.deepEqual(look(back), ['harbour', 'sea leaving'])
    assert.deepEqual(look(endFade(back, back[1])), ['harbour'])
  })

  test('a scene on its way out keeps going while yet another one arrives', () => {
    const onward = switchTo(switchTo(switchTo(harbour, 'sea'), 'harbour'), 'gallery')

    assert.deepEqual(look(onward), ['harbour', 'sea leaving', 'gallery'])
    assert.deepEqual(look(endFade(onward, onward[2])), ['gallery'])
  })

  test('a scene whose images are still loading waits, and the old one stays until it is there', () => {
    const during = switchTo(harbour, 'gallery', 'loading')

    assert.deepEqual(look(during), ['harbour', 'gallery loading'])
    assert.deepEqual(look(switchTo(during, 'harbour')), ['harbour'])
  })

  test('only the scene of the space on screen changes with it; the others stay as they last looked', () => {
    const during = showScene(switchTo(harbour, 'sea'), 'sea', 'the sea a minute later')

    assert.deepEqual(during.map((scene) => scene.picture), ['harbour as it looks now', 'the sea a minute later'])
  })
})
