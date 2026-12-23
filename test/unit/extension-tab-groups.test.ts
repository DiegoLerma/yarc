import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TAB_GROUP_COLORS, TAB_GROUP_ID_NONE, TabGroups } from '../../src/main/net/extension-tab-groups.ts'

test('TabGroups creates, queries, updates and cleans up empty groups', () => {
  const groups = new TabGroups()
  assert.equal(groups.groupIdOf(10), TAB_GROUP_ID_NONE)

  const first = groups.group([10, 11], { windowId: 1 })
  assert.equal(first.change.created?.id, first.groupId)
  assert.equal(first.change.created?.color, 'grey')
  assert.deepEqual(first.changedTabIds, [10, 11])
  assert.equal(groups.groupIdOf(10), first.groupId)
  assert.equal(groups.groupIdOf(11), first.groupId)

  const noOpGroup = groups.group([10, 11], { groupId: first.groupId, windowId: 1 })
  assert.equal(noOpGroup.change.updated, undefined)
  assert.deepEqual(noOpGroup.changedTabIds, [])

  const updated = groups.update(first.groupId, { title: 'Claude', color: 'orange', collapsed: true })
  assert.equal(updated.group.title, 'Claude')
  assert.equal(updated.group.color, 'orange')
  assert.equal(updated.group.collapsed, true)
  assert.equal(updated.change.updated?.title, 'Claude')
  assert.equal(groups.update(first.groupId, {}).change.updated, undefined)
  assert.equal(groups.query({ title: 'Clau*', color: 'orange', collapsed: true, windowId: -2 }, 1).length, 1)
  assert.equal(groups.query({ title: 'Clau*', windowId: 2 }).length, 0)
  assert.equal(groups.query({ title: 'Claud?' }).length, 1)

  assert.equal(groups.windowIdOf(10), 1)
  assert.throws(() => groups.update(first.groupId, { color: 'red', title: 42 as unknown as string }), /must be a string/)
  assert.equal(groups.get(first.groupId).color, 'orange')
  const second = groups.group([10, 11], { windowId: 2 })
  assert.deepEqual(
    second.change.removed.map((group) => group.id),
    [first.groupId]
  )
  assert.throws(() => groups.get(first.groupId), /No group with id/)

  assert.deepEqual(groups.ungroup([10]).change.removed, [])
  assert.equal(groups.groupIdOf(10), TAB_GROUP_ID_NONE)
  assert.equal(groups.groupIdOf(11), second.groupId)
  assert.equal(groups.windowIdOf(10), undefined)
  const closed = groups.removeTab(11)
  assert.deepEqual(
    closed.removed.map((group) => group.id),
    [second.groupId]
  )
  assert.throws(() => groups.update(second.groupId, { color: 'blue' }), /No group with id/)
})

test('TabGroups rejects invalid inputs and bounds title patterns', () => {
  const groups = new TabGroups()
  assert.throws(() => groups.group([], { windowId: 1 }), /empty/)
  const { groupId } = groups.group([1], { windowId: 1 })
  assert.throws(() => groups.group([2], { groupId, windowId: 2 }), /same window/)
  assert.throws(() => groups.update(groupId, { color: 'magenta' }), /Invalid tab group color/)
  assert.throws(() => groups.update(groupId, { title: null as unknown as string }), /must be a string/)
  assert.throws(() => groups.query({ title: null as unknown as string }), /must be a string/)
  assert.equal(TAB_GROUP_COLORS.includes('orange'), true)

  groups.update(groupId, { title: 'a'.repeat(120) + 'c' })
  assert.deepEqual(groups.query({ title: `${'*a'.repeat(30)}b` }), [])
})
