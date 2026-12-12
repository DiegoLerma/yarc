import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  isAllowedExecutionContext,
  isDebuggableOrigin,
  isDebuggableTabUrl,
  isRestrictedSubframeOrigin,
  isRestrictedSubframeUrl,
  isSupportedDebuggerVersion,
  mapDetachReason,
  parseObjectIdContext,
  parseTargetTabId,
  validateCdpCommand
} from '../../src/main/net/extension-debugger-policy.ts'

test('isSupportedDebuggerVersion accepts 1.0–1.3 and rejects unknown versions', () => {
  assert.equal(isSupportedDebuggerVersion('1.3'), true)
  assert.equal(isSupportedDebuggerVersion('1.2'), true)
  assert.equal(isSupportedDebuggerVersion('1.0'), true)
  assert.equal(isSupportedDebuggerVersion('2.0'), false)
  assert.equal(isSupportedDebuggerVersion(''), false)
  assert.equal(isSupportedDebuggerVersion(1.3), false)
})

test('isDebuggableTabUrl allows only web http/https and about:blank, excluding extension stores and privileged schemes', () => {
  assert.equal(isDebuggableTabUrl('https://claude.ai/chat'), true)
  assert.equal(isDebuggableTabUrl('http://127.0.0.1:8080/page'), true)
  assert.equal(isDebuggableTabUrl('about:blank'), true)
  assert.equal(isDebuggableTabUrl('about:blank#section'), true)
  assert.equal(isDebuggableTabUrl('https://chromewebstore.google.com/detail/claude/fcoeoabgfenejglbffodgkkbkcdhcgfn'), false)
  assert.equal(isDebuggableTabUrl('https://chromewebstore.google.com./detail/claude/fcoeoabgfenejglbffodgkkbkcdhcgfn'), false)
  assert.equal(isDebuggableTabUrl('https://chrome.google.com/webstore/category/extensions'), false)
  assert.equal(isDebuggableTabUrl('https://microsoftedge.microsoft.com/addons/detail/foo'), false)
  assert.equal(isDebuggableTabUrl('yarc://ui/index.html'), false)
  assert.equal(isDebuggableTabUrl('chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/panel.html'), false)
  assert.equal(isDebuggableTabUrl('file:///etc/passwd'), false)
  assert.equal(isDebuggableTabUrl('devtools://devtools/bundled/inspector.html'), false)
  assert.equal(isDebuggableTabUrl('javascript:alert(1)'), false)
  assert.equal(isDebuggableTabUrl('data:text/html,hi'), false)
})

test('isRestrictedSubframeUrl allows web, opaque, and same-extension subframes while blocking cross-extension and privileged frames', () => {
  const selfId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const otherId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  assert.equal(isRestrictedSubframeUrl('', selfId), false)
  assert.equal(isRestrictedSubframeUrl('about:blank', selfId), false)
  assert.equal(isRestrictedSubframeUrl('about:srcdoc', selfId), false)
  assert.equal(isRestrictedSubframeUrl('https://example.com/embed', selfId), false)
  assert.equal(isRestrictedSubframeUrl('data:text/html,ok', selfId), false)
  assert.equal(isRestrictedSubframeUrl('blob:https://example.com/123', selfId), false)
  assert.equal(isRestrictedSubframeUrl(`chrome-extension://${selfId}/frame.html`, selfId), false)

  assert.equal(isRestrictedSubframeUrl(`chrome-extension://${otherId}/frame.html`, selfId), true)
  assert.equal(isRestrictedSubframeUrl(`blob:chrome-extension://${otherId}/123`, selfId), true)
  assert.equal(isRestrictedSubframeUrl('yarc://practice/', selfId), true)
  assert.equal(isRestrictedSubframeUrl('file:///etc/passwd', selfId), true)
  assert.equal(isRestrictedSubframeUrl('https://chromewebstore.google.com/detail/x', selfId), true)

  assert.equal(isDebuggableOrigin('null'), true)
  assert.equal(isDebuggableOrigin('https://example.com'), true)
  assert.equal(isDebuggableOrigin('https://chromewebstore.google.com'), false)
  assert.equal(isDebuggableOrigin(`chrome-extension://${otherId}`), false)
  assert.equal(isRestrictedSubframeOrigin(`chrome-extension://${otherId}`, selfId), true)
  assert.equal(isRestrictedSubframeOrigin(`chrome-extension://${selfId}`, selfId), false)
  assert.equal(isRestrictedSubframeOrigin('https://chromewebstore.google.com', selfId), true)
})

test('parseTargetTabId accepts numeric tabId or tab-<id> targetId and rejects extension targets', () => {
  assert.equal(parseTargetTabId({ tabId: 42 }), 42)
  assert.equal(parseTargetTabId({ targetId: 'tab-19' }), 19)
  assert.throws(() => parseTargetTabId({ extensionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }), /not supported/)
  assert.throws(() => parseTargetTabId({ tabId: -1 }), /Invalid tab id/)
  assert.throws(() => parseTargetTabId({ targetId: 'browser' }), /No target with id/)
  assert.throws(() => parseTargetTabId({}), /must be specified/)
})

test('validateCdpCommand enforces a tab-scoped allowlist and blocks local file reads, profile-wide escapes, and unsafe navigations', () => {
  assert.deepEqual(validateCdpCommand('Runtime.evaluate', { expression: '1+1', returnByValue: true }), {
    method: 'Runtime.evaluate',
    params: { expression: '1+1', returnByValue: true }
  })
  assert.deepEqual(validateCdpCommand('DOM.getDocument', undefined), { method: 'DOM.getDocument', params: undefined })
  assert.deepEqual(validateCdpCommand('Accessibility.getFullAXTree', {}), { method: 'Accessibility.getFullAXTree', params: {} })
  assert.deepEqual(validateCdpCommand('Input.dispatchDragEvent', { type: 'dragEnter', x: 1, y: 2, data: { items: [], files: [] } }), {
    method: 'Input.dispatchDragEvent',
    params: { type: 'dragEnter', x: 1, y: 2, data: { items: [], files: [] } }
  })
  assert.deepEqual(validateCdpCommand('Network.loadNetworkResource', { url: 'https://example.com/a.js' }), {
    method: 'Network.loadNetworkResource',
    params: { url: 'https://example.com/a.js' }
  })
  assert.deepEqual(validateCdpCommand('Page.navigate', { url: 'https://example.com' }), {
    method: 'Page.navigate',
    params: { url: 'https://example.com' }
  })

  for (const [method, params] of [
    ['Browser.close', {}],
    ['Target.createTarget', { url: 'https://example.com' }],
    ['SystemInfo.getInfo', {}],
    ['Extensions.loadUnpacked', { path: '/tmp/evil' }],
    ['extensions.getStorageItems', { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', area: 'local' }],
    ['Storage.getCookies', {}],
    ['Debugger.enable', {}],
    ['Debugger.evaluateOnCallFrame', { callFrameId: '1', expression: '1' }],
    ['HeapProfiler.takeHeapSnapshot', {}],
    ['HeapProfiler.getObjectByHeapObjectId', { objectId: '1' }],
    ['Storage.clearDataForOrigin', { origin: 'https://bank.example', storageTypes: 'all' }],
    ['IndexedDB.requestData', {}],
    ['CacheStorage.requestCacheNames', {}],
    ['ServiceWorker.stopAllWorkers', {}],
    ['Security.setIgnoreCertificateErrors', { ignore: true }],
    ['IO.read', { handle: '1' }],
    ['Tracing.start', {}],
    ['DOM.setFileInputFiles', { files: ['/etc/passwd'], backendNodeId: 1 }],
    ['dom.setFileInputFiles', { files: ['/etc/passwd'] }],
    ['DOM.getFileInfo', { objectId: '1' }],
    ['Network.getAllCookies', {}],
    ['Network.getCookies', { urls: ['https://bank.example'] }],
    ['Network.setCookie', { name: 'a', value: 'b', url: 'https://bank.example' }],
    ['Network.setCookies', { cookies: [] }],
    ['Network.deleteCookies', { name: 'a', url: 'https://bank.example' }],
    ['Network.clearBrowserCookies', {}],
    ['Network.clearBrowserCache', {}],
    ['Page.close', {}],
    ['Page.setDownloadBehavior', { behavior: 'allow', downloadPath: '/tmp' }]
  ] as [string, Record<string, unknown>][]) {
    assert.throws(() => validateCdpCommand(method, params), /not allowed/, method)
  }

  assert.throws(
    () => validateCdpCommand('Page.createIsolatedWorld', { frameId: '1', grantUniveralAccess: true }),
    /universal access/
  )
  assert.throws(
    () => validateCdpCommand('Page.createIsolatedWorld', { frameId: '1', grantUniversalAccess: true }),
    /universal access/
  )
  assert.deepEqual(validateCdpCommand('Page.createIsolatedWorld', { frameId: '1', grantUniveralAccess: false }), {
    method: 'Page.createIsolatedWorld',
    params: { frameId: '1', grantUniveralAccess: false }
  })
  assert.throws(
    () => validateCdpCommand('Fetch.continueRequest', { requestId: '1', url: 'https://chromewebstore.google.com/detail/x' }),
    /HTTP\(S\) URLs/
  )
  assert.throws(
    () => validateCdpCommand('Network.continueInterceptedRequest', { interceptionId: '1', url: 'file:///etc/passwd' }),
    /HTTP\(S\) URLs/
  )
  assert.throws(
    () => validateCdpCommand('Network.continueInterceptedRequest', { interceptionId: '1', url: 'https://chromewebstore.google.com./detail/x' }),
    /HTTP\(S\) URLs/
  )
  assert.throws(
    () => validateCdpCommand('Fetch.continueRequest', { requestId: '1', url: 'file:///etc/passwd' }),
    /HTTP\(S\) URLs/
  )
  assert.deepEqual(validateCdpCommand('Fetch.continueRequest', { requestId: '1', url: 'https://example.com/ok' }), {
    method: 'Fetch.continueRequest',
    params: { requestId: '1', url: 'https://example.com/ok' }
  })
  assert.throws(
    () =>
      validateCdpCommand('Fetch.fulfillRequest', {
        requestId: '1',
        responseCode: 302,
        responseHeaders: [{ name: 'Location', value: 'https://chromewebstore.google.com/' }]
      }),
    /restricted URL/
  )
  assert.throws(
    () =>
      validateCdpCommand('Fetch.fulfillRequest', {
        requestId: '1',
        responseCode: 302,
        responseHeaders: [{ name: 'location', value: '//chromewebstore.google.com/x' }]
      }),
    /restricted URL/
  )
  assert.throws(
    () =>
      validateCdpCommand('Fetch.fulfillRequest', {
        requestId: '1',
        responseCode: 302,
        binaryResponseHeaders: Buffer.from('Location: https://chromewebstore.google.com/\0').toString('base64')
      }),
    /restricted URL/
  )
  assert.throws(
    () =>
      validateCdpCommand('Fetch.continueResponse', {
        requestId: '1',
        responseHeaders: [{ name: 'Location', value: 'file:///etc/passwd' }]
      }),
    /restricted URL/
  )
  assert.throws(
    () =>
      validateCdpCommand('Network.continueInterceptedRequest', {
        interceptionId: '1',
        rawResponse: Buffer.from('HTTP/1.1 302 Found\r\nLocation: https://chromewebstore.google.com/\r\n\r\n').toString('base64')
      }),
    /restricted URL/
  )
  assert.throws(
    () => validateCdpCommand('Runtime.addBinding', { name: 'leak', executionContextName: 'Other Ext' }),
    /requires an allowed executionContextId/
  )
  assert.throws(
    () => validateCdpCommand('Runtime.addBinding', { name: 'leak' }),
    /requires an allowed executionContextId/
  )
  assert.deepEqual(validateCdpCommand('Runtime.addBinding', { name: 'ok', executionContextId: 1 }), {
    method: 'Runtime.addBinding',
    params: { name: 'ok', executionContextId: 1 }
  })
  assert.deepEqual(
    validateCdpCommand('Fetch.fulfillRequest', {
      requestId: '1',
      responseCode: 302,
      responseHeaders: [{ name: 'Location', value: '/next-page' }]
    }),
    {
      method: 'Fetch.fulfillRequest',
      params: { requestId: '1', responseCode: 302, responseHeaders: [{ name: 'Location', value: '/next-page' }] }
    }
  )
  assert.throws(
    () => validateCdpCommand('Input.dispatchDragEvent', { type: 'drop', x: 0, y: 0, data: { files: ['/etc/passwd'] } }),
    /local files/
  )
  assert.throws(() => validateCdpCommand('Network.loadNetworkResource', { url: 'file:///etc/passwd' }), /HTTP\(S\) URLs/)
  assert.throws(() => validateCdpCommand('Page.navigate', { url: 'file:///etc/passwd' }), /restricted URL/)
  assert.throws(() => validateCdpCommand('Page.navigate', { url: 'yarc://ui/index.html' }), /restricted URL/)
  assert.throws(() => validateCdpCommand('Page.navigate', { url: 'https://chromewebstore.google.com/detail/x' }), /restricted URL/)
  assert.throws(() => validateCdpCommand('not-a-method', {}), /Invalid debugger command/)
  assert.throws(() => validateCdpCommand('Runtime.evaluate', ['bad']), /must be an object/)
})

test('isAllowedExecutionContext isolates other extensions and unknown isolated worlds', () => {
  const selfId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const otherId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  const created = new Set([7])
  assert.equal(isAllowedExecutionContext({ id: 1, origin: 'https://example.com', auxData: { isDefault: true } }, selfId, created), true)
  assert.equal(isAllowedExecutionContext({ id: 2, origin: `chrome-extension://${selfId}`, auxData: { isDefault: false } }, selfId, created), true)
  assert.equal(isAllowedExecutionContext({ id: 7, origin: 'https://example.com', auxData: { isDefault: false } }, selfId, created), true)
  assert.equal(isAllowedExecutionContext({ id: 3, origin: `chrome-extension://${otherId}`, auxData: { isDefault: false } }, selfId, created), false)
  assert.equal(isAllowedExecutionContext({ id: 4, origin: 'https://example.com', auxData: { isDefault: false } }, selfId, created), false)
  assert.equal(isAllowedExecutionContext(undefined, selfId, created), false)
})

test('parseObjectIdContext extracts the executionContextId segment from V8 RemoteObjectId strings', () => {
  assert.equal(parseObjectIdContext('-7932564181931227688.1.42'), 1)
  assert.equal(parseObjectIdContext('12345.7.1'), 7)
  assert.equal(parseObjectIdContext('not-an-object-id'), undefined)
  assert.equal(parseObjectIdContext('123.abc.1'), undefined)
  assert.equal(parseObjectIdContext(null), undefined)
})

test('mapDetachReason maps Electron reasons to Chrome DetachReason values', () => {
  assert.equal(mapDetachReason('target closed'), 'target_closed')
  assert.equal(mapDetachReason('target_closed'), 'target_closed')
  assert.equal(mapDetachReason('Render process gone.'), 'target_closed')
  assert.equal(mapDetachReason('crashed'), 'target_closed')
  assert.equal(mapDetachReason('canceled by user'), 'canceled_by_user')
  assert.equal(mapDetachReason('replaced_with_devtools'), 'canceled_by_user')
})
