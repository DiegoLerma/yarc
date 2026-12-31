import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ALL_SPACES, actableItem, agentSpaces, historyReadable, readableArchive, readableItem, spaceScope } from '../../src/shared/agent.ts'
import { refusal } from '../../src/main/net/agent-server.ts'
import type { PersistedState, Space } from '../../src/shared/types.ts'

const tab = (id: string) => ({ kind: 'tab' as const, id, url: `https://example.com/${id}`, title: id, lastActive: 0 })
const space = (id: string, profileId: string, access?: { agentAccess?: Space['agentAccess']; aiChatAccess?: Space['aiChatAccess'] }) =>
  ({ id, name: id, color: '#000', profileId, ...access, pinned: [], today: [tab(`${id}-today`)], splits: [] }) as Space

test('a space-scoped session reaches only its own chat-shared space and stays separate from external app access', () => {
  const twoInOneProfile = {
    profiles: [
      { id: 'p1', name: 'Default', favorites: [tab('fav')] },
      { id: 'p2', name: 'Work', favorites: [] }
    ],
    spaces: [
      space('alpha', 'p1', { aiChatAccess: 'act' }),
      space('beta', 'p1', { agentAccess: 'act', aiChatAccess: 'act' }),
      space('external-only', 'p1', { agentAccess: 'act' }),
      space('none', 'p1'),
      space('solo', 'p2', { aiChatAccess: 'act' })
    ],
    archive: [
      { id: 'a1', url: 'https://example.com/a', title: 'A', spaceId: 'alpha', archivedAt: 0 },
      { id: 'b1', url: 'https://example.com/b', title: 'B', spaceId: 'beta', archivedAt: 0 }
    ]
  } as unknown as PersistedState

  assert.deepEqual(
    agentSpaces(twoInOneProfile, ALL_SPACES).map((entry) => entry.id),
    ['beta', 'external-only']
  )
  assert.deepEqual(
    agentSpaces(twoInOneProfile, spaceScope('alpha')).map((entry) => entry.id),
    ['alpha']
  )
  assert.deepEqual(agentSpaces(twoInOneProfile, spaceScope('external-only')), [])
  assert.deepEqual(agentSpaces(twoInOneProfile, spaceScope('none')), [])
  assert.deepEqual(agentSpaces(twoInOneProfile, spaceScope('missing')), [])

  assert.equal(readableItem(twoInOneProfile, 'alpha-today', spaceScope('alpha'))?.space.id, 'alpha')
  assert.equal(actableItem(twoInOneProfile, 'alpha-today', spaceScope('alpha'))?.space.id, 'alpha')
  assert.equal(readableItem(twoInOneProfile, 'alpha-today', ALL_SPACES), undefined)
  assert.equal(readableItem(twoInOneProfile, 'beta-today', spaceScope('alpha')), undefined)
  assert.equal(actableItem(twoInOneProfile, 'beta-today', spaceScope('alpha')), undefined)
  assert.equal(readableItem(twoInOneProfile, 'fav', spaceScope('alpha')), undefined)

  assert.deepEqual(
    readableArchive(twoInOneProfile, spaceScope('alpha')).map((entry) => entry.id),
    ['a1']
  )
  assert.equal(historyReadable(twoInOneProfile, 'p1', spaceScope('alpha')), false)
  assert.equal(historyReadable(twoInOneProfile, 'p2', spaceScope('solo')), true)
  assert.equal(historyReadable(twoInOneProfile, 'p2', spaceScope('alpha')), false)
})

test('a space-scoped server refuses the external token and wrong host or origin headers', () => {
  const spaceToken = 'space_token_0123456789abcdefghijklmnopqrstuvwxyz'
  const externalToken = 'external_token_0123456789abcdefghijklmnopqrstuv'
  assert.equal(refusal({ host: '127.0.0.1:51234', authorization: `Bearer ${spaceToken}` }, 51234, spaceToken), undefined)
  assert.equal(refusal({ host: '127.0.0.1:51234', authorization: `Bearer ${externalToken}` }, 51234, spaceToken), 401)
  assert.equal(refusal({ host: '127.0.0.1:47821', authorization: `Bearer ${spaceToken}` }, 51234, spaceToken), 403)
  assert.equal(refusal({ host: '127.0.0.1:51234', origin: 'https://evil.example', authorization: `Bearer ${spaceToken}` }, 51234, spaceToken), 403)
})
