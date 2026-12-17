import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  filterExtensionContexts,
  resolveSidePanelUrl,
  SidePanelRegistry,
  type ExtensionContext
} from '../../src/main/net/extension-side-panel-state.ts'
import { dockedSidePanelLayout, SIDE_PANEL_WIDTH, sidePanelWidthWithin } from '../../src/shared/side-panel-layout.ts'
import { PANE_BAR, SPLIT_GAP } from '../../src/shared/split.ts'

test('dockedSidePanelLayout places the panel on the right while preserving page minimum width', () => {
  const content = { x: 260, y: 32, width: 1100, height: 800 }
  const laidOut = dockedSidePanelLayout(content, SIDE_PANEL_WIDTH.default)
  assert.equal(laidOut.bar.width, 380)
  assert.equal(laidOut.bar.height, PANE_BAR)
  assert.equal(laidOut.panel.width, 380)
  assert.equal(laidOut.panel.height, 800 - PANE_BAR)
  assert.equal(laidOut.main.width + SPLIT_GAP + laidOut.bar.width, content.width)
  assert.equal(laidOut.bar.x, laidOut.main.x + laidOut.main.width + SPLIT_GAP)
  assert.equal(laidOut.panel.y, laidOut.bar.y + laidOut.bar.height)

  assert.equal(sidePanelWidthWithin(1100, 100), SIDE_PANEL_WIDTH.min)
  assert.equal(sidePanelWidthWithin(1600, 999), SIDE_PANEL_WIDTH.max)
  assert.equal(sidePanelWidthWithin(700, 500), 700 - 320 - SPLIT_GAP)
  assert.equal(sidePanelWidthWithin(540, 380), 540 - 320 - SPLIT_GAP)
  assert.equal(sidePanelWidthWithin(400, 380), 0)
  const narrow = dockedSidePanelLayout({ x: 8, y: 8, width: 342, height: 400 }, 380)
  assert.equal(narrow.main.width, 342)
  assert.equal(narrow.bar.width, 0)
  assert.equal(narrow.panel.width, 0)
})

test('resolveSidePanelUrl keeps side panel documents strictly inside the owning extension origin', () => {
  const extensionId = 'fcoeoabgfenejglbffodgkkbkcdhcgfn'
  assert.deepEqual(resolveSidePanelUrl(extensionId, 'sidepanel.html'), {
    url: `chrome-extension://${extensionId}/sidepanel.html`,
    normalizedPath: 'sidepanel.html'
  })
  assert.deepEqual(resolveSidePanelUrl(extensionId, '/views/panel.html?tab=1#chat'), {
    url: `chrome-extension://${extensionId}/views/panel.html?tab=1#chat`,
    normalizedPath: 'views/panel.html?tab=1#chat'
  })
  const colonPath = resolveSidePanelUrl(extensionId, '/views:chat.html')
  assert.equal(colonPath.url, `chrome-extension://${extensionId}/views:chat.html`)
  assert.equal(resolveSidePanelUrl(extensionId, colonPath.normalizedPath).url, colonPath.url)
  const doubleSlashColon = resolveSidePanelUrl(extensionId, '/.//views:x.html')
  assert.equal(doubleSlashColon.normalizedPath, '/views:x.html')
  assert.equal(resolveSidePanelUrl(extensionId, doubleSlashColon.normalizedPath).url, `chrome-extension://${extensionId}/views:x.html`)
  assert.throws(() => resolveSidePanelUrl(extensionId, ''), /non-empty/)
  assert.throws(() => resolveSidePanelUrl(extensionId, 'https://example.com/evil.html'), /extension origin/)
  assert.throws(() => resolveSidePanelUrl(extensionId, '//example.com/evil.html'), /extension origin/)
  assert.throws(() => resolveSidePanelUrl(extensionId, 'javascript:alert(1)'), /extension origin/)
  assert.throws(() => resolveSidePanelUrl(extensionId, 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/x.html'), /extension origin/)
})

test('SidePanelRegistry merges manifest default, global options, and per-tab overrides', () => {
  const extensionId = 'fcoeoabgfenejglbffodgkkbkcdhcgfn'
  const registry = new SidePanelRegistry()
  registry.setDefaultPath(extensionId, 'default.html')
  assert.deepEqual(registry.getOptions(extensionId), { path: 'default.html', enabled: true })
  registry.setDefaultPath(extensionId, undefined)
  assert.deepEqual(registry.getOptions(extensionId), { enabled: true })
  registry.setDefaultPath(extensionId, 'default.html')

  registry.setOptions(extensionId, { path: 'global.html' })
  assert.deepEqual(registry.getOptions(extensionId), { path: 'global.html', enabled: true })

  registry.setOptions(extensionId, { tabId: 7, path: 'tab7.html', enabled: true })
  assert.equal(registry.hasTabPanel(extensionId, 7), true)
  assert.equal(registry.hasTabPanel(extensionId, 8), false)
  assert.deepEqual(registry.getOptions(extensionId, 7), { tabId: 7, path: 'tab7.html', enabled: true })
  assert.deepEqual(registry.getOptions(extensionId, 8), { tabId: 8, path: 'global.html', enabled: true })

  registry.setOptions(extensionId, { tabId: 7, enabled: false })
  assert.deepEqual(registry.resolveTarget(extensionId, 7), { enabled: false })
  assert.deepEqual(registry.resolveTarget(extensionId, 8), { enabled: true, url: `chrome-extension://${extensionId}/global.html` })

  assert.deepEqual(registry.getPanelBehavior(extensionId), { openPanelOnActionClick: false })
  registry.setPanelBehavior(extensionId, { openPanelOnActionClick: true })
  assert.deepEqual(registry.getPanelBehavior(extensionId), { openPanelOnActionClick: true })

  registry.removeTab(7)
  assert.deepEqual(registry.getOptions(extensionId, 7), { tabId: 7, path: 'global.html', enabled: true })
  assert.deepEqual(registry.getOptions(extensionId, null), { path: 'global.html', enabled: true })
  registry.setOptions(extensionId, { tabId: null, path: 'updated.html' })
  assert.deepEqual(registry.getOptions(extensionId), { path: 'updated.html', enabled: true })

  const persisted = registry.exportPersisted()
  assert.deepEqual(persisted, { [extensionId]: { openPanelOnActionClick: true, path: 'updated.html' } })
  const restored = new SidePanelRegistry()
  restored.importPersisted({
    ...persisted,
    invalidId: { openPanelOnActionClick: true },
    aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: { path: 'https://evil.example/x.html' }
  })
  assert.deepEqual(restored.getPanelBehavior(extensionId), { openPanelOnActionClick: true })
  assert.deepEqual(restored.getOptions(extensionId), { path: 'updated.html', enabled: true })
  assert.deepEqual(restored.getOptions('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), { enabled: true })

  assert.throws(() => registry.setOptions(extensionId, { tabId: -1, path: 'a.html' }), /Invalid tab id/)
  assert.throws(() => registry.setPanelBehavior(extensionId, { openPanelOnActionClick: 'yes' as unknown as boolean }), /boolean/)

  registry.removeExtension(extensionId)
  assert.deepEqual(registry.getPanelBehavior(extensionId), { openPanelOnActionClick: false })
})

test('filterExtensionContexts filters SIDE_PANEL contexts by Chrome runtime.getContexts fields', () => {
  const extensionId = 'fcoeoabgfenejglbffodgkkbkcdhcgfn'
  const contexts: ExtensionContext[] = [
    {
      contextType: 'SIDE_PANEL',
      contextId: 'ctx-1',
      documentId: 'doc-1',
      documentOrigin: `chrome-extension://${extensionId}`,
      documentUrl: `chrome-extension://${extensionId}/panel.html`,
      incognito: false,
      tabId: 10,
      windowId: 1
    },
    {
      contextType: 'SIDE_PANEL',
      contextId: 'ctx-2',
      documentId: 'doc-2',
      documentOrigin: `chrome-extension://${extensionId}`,
      documentUrl: `chrome-extension://${extensionId}/other.html`,
      incognito: false,
      tabId: -1,
      windowId: 2
    }
  ]

  assert.equal(filterExtensionContexts(contexts).length, 2)
  assert.deepEqual(
    filterExtensionContexts(contexts, { contextTypes: ['SIDE_PANEL'], tabIds: [10] }).map((item) => item.contextId),
    ['ctx-1']
  )
  assert.deepEqual(
    filterExtensionContexts(contexts, { windowIds: [2] }).map((item) => item.contextId),
    ['ctx-2']
  )
  assert.deepEqual(filterExtensionContexts(contexts, { contextTypes: ['POPUP'] }), [])
  assert.deepEqual(filterExtensionContexts(contexts, { incognito: true }), [])
})
