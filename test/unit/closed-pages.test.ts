import assert from 'node:assert/strict'
import { beforeEach, describe, mock, test } from 'node:test'
import type { ID, TabItem } from '../../src/shared/types.ts'
import { ClosedPages, KEPT_FOR_MS, MOST_KEPT } from '../../src/main/features/closed-pages.ts'

const PROFILE = 'home'
const TYPED = { text: true, password: false }
const NOTHING_LEFT = { text: false, password: false }

class FakePage {
  destroyed = false
  itemId = 'open'
  profileId = PROFILE
  address = 'https://mail.example/draft'
  muted = false
  frozen = false
  answers = Promise.resolve(TYPED)
  freezes = true
  stoppedWhile: string[] = []
  wc = { isAudioMuted: () => this.muted, setAudioMuted: (muted: boolean) => void (this.muted = muted) }
  putAway = () => this.answers
  stopWithFrames = () => void this.stoppedWhile.push(this.frozen ? 'frozen' : 'running')
  async setFrozen(frozen: boolean): Promise<void> {
    if (!this.freezes) throw new Error('another debugger is attached')
    this.frozen = frozen
  }
  destroy = () => void (this.destroyed = true)
}

let told: unknown[]
let live: Map<ID, unknown>
let closed: ClosedPages
const item = (id: ID): TabItem => ({ id, url: 'https://mail.example/', title: 'Mail', lastActive: 0 })
const close = (id: ID, page: FakePage) => closed.keep(id, page as never, {} as never)

beforeEach(() => {
  mock.timers.reset()
  mock.timers.enable({ apis: ['setTimeout'] })
  told = []
  live = new Map()
  closed = new ClosedPages({ live: live as never, devtools: { close: () => {} } as never, profiles: {} as never, forgetSleep: () => {}, resumeIn: (_window, run) => run(), toast: (_text, { press } = {}) => void told.push(press) })
})

describe('pages closed with text typed in them', () => {
  test('one is silent and stands still while it is closed, and comes back as it was', async () => {
    const page = new FakePage()
    await close('mail', page)
    assert.deepEqual([page.destroyed, page.muted, page.frozen], [false, true, true])

    const mail = item('mail')
    assert.equal(closed.takeBack(mail, PROFILE), page)
    assert.equal(live.get('mail'), page)
    assert.deepEqual([page.muted, page.frozen, page.itemId, mail.url], [false, false, 'mail', page.address])
    mock.timers.tick(KEPT_FOR_MS)
    assert.equal(page.destroyed, false)
  })

  test('what it was sending stops once it stands still and can not start that again', async () => {
    const page = new FakePage()
    await close('mail', page)
    assert.deepEqual(page.stoppedWhile, ['frozen'])
  })

  test('one taken back just before it stands still goes on with what it was sending', async () => {
    const page = Object.assign(new FakePage(), { setFrozen: async (frozen: boolean) => void (frozen && closed.takeBack(item('mail'), PROFILE)) })
    await close('mail', page)
    assert.deepEqual([page.destroyed, page.stoppedWhile], [false, []])
  })

  test('one the user had muted is still muted when it comes back', async () => {
    const page = Object.assign(new FakePage(), { muted: true })
    await close('mail', page)
    closed.takeBack(item('mail'), PROFILE)
    assert.equal(page.muted, true)
  })

  test('it ends after five minutes', async () => {
    const page = new FakePage()
    await close('mail', page)
    mock.timers.tick(KEPT_FOR_MS - 1)
    assert.equal(page.destroyed, false)
    mock.timers.tick(1)
    assert.equal(page.destroyed, true)
    assert.equal(closed.takeBack(item('mail'), PROFILE), undefined)
  })

  test('closing a fourth ends the first', async () => {
    const pages = Array.from({ length: MOST_KEPT + 1 }, () => new FakePage())
    for (const [index, page] of pages.entries()) await close(`page-${index}`, page)
    assert.deepEqual(pages.map((page) => page.destroyed), [true, false, false, false])
  })

  test('it ends at once when its text is gone, it does not answer or it cannot stand still', async () => {
    const sent = Object.assign(new FakePage(), { answers: Promise.resolve(NOTHING_LEFT) })
    await close('sent', sent)
    const busy = Object.assign(new FakePage(), { freezes: false })
    await close('busy', busy)
    const hung = Object.assign(new FakePage(), { answers: new Promise<typeof TYPED>(() => {}) })
    const settled = close('hung', hung)
    mock.timers.tick(KEPT_FOR_MS - 1)
    await settled
    assert.deepEqual([sent.destroyed, busy.destroyed, hung.destroyed], [true, true, true])
  })

  test('only a page that is kept is told of, with Undo for a tab that left the sidebar and a way to it for a pinned one', async () => {
    await close('today', new FakePage())
    await close('pinned', new FakePage())
    closed.offerUndo('today', 4)
    closed.offerUndo('pinned')
    closed.offerUndo('never-closed', 5)
    assert.deepEqual(told, [
      { kind: 'undo', step: 4 },
      { kind: 'activate', id: 'pinned' }
    ])
  })

  test('it is not given to a tab that uses another profile by now', async () => {
    const page = new FakePage()
    await close('mail', page)
    assert.equal(closed.takeBack(item('mail'), 'work'), undefined)
    assert.equal(page.destroyed, true)
  })

  test('clearing the archive ends them all', async () => {
    const pages = [new FakePage(), new FakePage()]
    await close('one', pages[0])
    await close('two', pages[1])
    closed.endAll()
    assert.deepEqual(pages.map((page) => page.destroyed), [true, true])
  })
})
