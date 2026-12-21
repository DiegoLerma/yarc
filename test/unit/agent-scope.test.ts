import assert from 'node:assert/strict'
import { test } from 'node:test'
import { actableItem, agentSpaces, historyReadable, readableArchive, readableItem } from '../../src/shared/agent.ts'
import { refusal } from '../../src/main/net/agent-server.ts'
import type { PersistedState, Space } from '../../src/shared/types.ts'

const tab = (id: string) => ({ kind: 'tab' as const, id, url: `https://example.com/${id}`, title: id, lastActive: 0 })
const space = (id: string, profileId: string, agentAccess?: Space['agentAccess']) =>
  ({ id, name: id, color: '#000', profileId, agentAccess, pinned: [], today: [tab(`${id}-today`)], splits: [] }) as Space

test('a space-scoped session reaches only its own shared space, archive, and single-space profile history', () => {
  const twoInOneProfile = {
    profiles: [
      { id: 'p1', name: 'Default', favorites: [tab('fav')] },
      { id: 'p2', name: 'Work', favorites: [] }
    ],
    spaces: [
      space('alpha', 'p1', 'act'),
      space('beta', 'p1', 'act'),
      space('none', 'p1'),
      space('solo', 'p2', 'act')
    ],
    archive: [
      { id: 'a1', url: 'https://example.com/a', title: 'A', spaceId: 'alpha', archivedAt: 0 },
      { id: 'b1', url: 'https://example.com/b', title: 'B', spaceId: 'beta', archivedAt: 0 }
    ]
  } as unknown as PersistedState

  assert.deepEqual(
    agentSpaces(twoInOneProfile, 'alpha').map((entry) => entry.id),
    ['alpha']
  )
  assert.deepEqual(agentSpaces(twoInOneProfile, 'none'), [])
  assert.deepEqual(agentSpaces(twoInOneProfile, 'missing'), [])

  assert.equal(readableItem(twoInOneProfile, 'alpha-today', 'alpha')?.space.id, 'alpha')
  assert.equal(actableItem(twoInOneProfile, 'alpha-today', 'alpha')?.space.id, 'alpha')
  assert.equal(readableItem(twoInOneProfile, 'beta-today', 'alpha'), undefined)
  assert.equal(actableItem(twoInOneProfile, 'beta-today', 'alpha'), undefined)
  assert.equal(readableItem(twoInOneProfile, 'fav', 'alpha'), undefined)

  assert.deepEqual(
    readableArchive(twoInOneProfile, 'alpha').map((entry) => entry.id),
    ['a1']
  )
  assert.equal(historyReadable(twoInOneProfile, 'p1', 'alpha'), false)
  assert.equal(historyReadable(twoInOneProfile, 'p2', 'solo'), true)
  assert.equal(historyReadable(twoInOneProfile, 'p2', 'alpha'), false)
})

test('a space-scoped server refuses the external token and wrong host or origin headers', () => {
  const panelToken = 'panel_token_0123456789abcdefghijklmnopqrstuvwxyz'
  const externalToken = 'external_token_0123456789abcdefghijklmnopqrstuv'
  assert.equal(refusal({ host: '127.0.0.1:51234', authorization: `Bearer ${panelToken}` }, 51234, panelToken), undefined)
  assert.equal(refusal({ host: '127.0.0.1:51234', authorization: `Bearer ${externalToken}` }, 51234, panelToken), 401)
  assert.equal(refusal({ host: '127.0.0.1:47821', authorization: `Bearer ${panelToken}` }, 51234, panelToken), 403)
  assert.equal(refusal({ host: '127.0.0.1:51234', origin: 'https://evil.example', authorization: `Bearer ${panelToken}` }, 51234, panelToken), 403)
})
