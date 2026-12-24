import assert from 'node:assert/strict'
import { test } from 'node:test'
import { orderOnceBack } from '../../src/main/features/put-away.ts'

function today(...ids: string[]) {
  let shown = ids
  let away: { itemId: string; nextId?: string }[] = []
  return {
    putAway(id: string) {
      const order = orderOnceBack(shown, away)
      away.unshift({ itemId: id, nextId: order[order.indexOf(id) + 1] })
      shown = shown.filter((other) => other !== id)
    },
    bringBack(id: string) {
      shown = orderOnceBack(shown, away).filter((other) => other === id || shown.includes(other))
      away = away.filter(({ itemId }) => itemId !== id)
    },
    open: (id: string) => shown.unshift(id),
    close(id: string) {
      shown = shown.filter((other) => other !== id)
    },
    order: () => shown.join(' ')
  }
}

const everyOrder = (ids: string[]): string[][] => (ids.length ? ids.flatMap((id) => everyOrder(ids.filter((other) => other !== id)).map((rest) => [id, ...rest])) : [[]])

test('tabs put away one after another come back in the order they had, in whatever order that happens', () => {
  for (const leaving of everyOrder(['b', 'c', 'e'])) {
    for (const returning of everyOrder(['b', 'c', 'e'])) {
      const list = today('a', 'b', 'c', 'd', 'e')
      leaving.forEach(list.putAway)
      assert.equal(list.order(), 'a d')
      returning.forEach(list.bringBack)
      assert.equal(list.order(), 'a b c d e', `left ${leaving}, back ${returning}`)
    }
  }
})

test('a tab comes back in its place among tabs opened since, and at the end once what followed it is closed', () => {
  const list = today('a', 'b', 'c')
  list.putAway('b')
  list.open('new')
  list.bringBack('b')
  assert.equal(list.order(), 'new a b c')
  list.putAway('a')
  list.putAway('b')
  list.close('c')
  list.bringBack('a')
  list.bringBack('b')
  assert.equal(list.order(), 'new a b')
})
