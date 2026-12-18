import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  isAllowedCdpEvent,
  isAllowedExecutionContext,
  isDebuggableOrigin,
  isDebuggableTabUrl,
  isRestrictedSubframeOrigin,
  isRestrictedSubframeUrl,
  isSupportedDebuggerVersion,
  mapDetachReason,
  parseObjectIdContext,
  parseTargetTabId,
  truncateExtensionName,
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

test('truncateExtensionName keeps short names intact, collapses whitespace, and caps long names with an ellipsis', () => {
  assert.equal(truncateExtensionName('Claude in Chrome'), 'Claude in Chrome')
  assert.equal(truncateExtensionName('  My   Extension  '), 'My Extension')
  const truncated = truncateExtensionName('A'.repeat(60))
  assert.equal([...truncated].length, 40)
  assert.equal(truncated.endsWith('…'), true)
  const emoji = truncateExtensionName('🧪'.repeat(45))
  assert.equal([...emoji].length, 40)
  assert.equal(emoji.endsWith('…'), true)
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

test('validateCdpCommand enforces an exact case-sensitive method allowlist and refuses unlisted or unsafe commands', () => {
  for (const [method, params] of [
    ['DOM.enable', undefined],
    ['DOM.describeNode', { backendNodeId: 1 }],
    ['DOM.getNodeForLocation', { x: 10, y: 10 }],
    ['DOM.performSearch', { query: 'button' }],
    ['DOM.discardSearchResults', { searchId: '1' }],
    ['Emulation.setFocusEmulationEnabled', { enabled: true }],
    ['Input.cancelDragging', {}],
    ['Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a' }],
    ['Input.dispatchMouseEvent', { type: 'mousePressed', x: 10, y: 20 }],
    ['Input.insertText', { text: 'hi' }],
    ['Network.enable', {}],
    ['Network.disable', {}],
    ['Network.setBypassServiceWorker', { bypass: true }],
    ['Page.bringToFront', {}],
    ['Page.captureScreenshot', { format: 'png' }],
    ['Page.enable', {}],
    ['Page.getFrameTree', {}],
    ['Page.getLayoutMetrics', {}],
    ['Page.getNavigationHistory', {}],
    ['Page.handleJavaScriptDialog', { accept: true }],
    ['Page.screencastFrameAck', { sessionId: 1 }],
    ['Page.startScreencast', { format: 'jpeg' }],
    ['Page.stopLoading', {}],
    ['Page.stopScreencast', {}],
    ['Runtime.enable', {}],
    ['Runtime.evaluate', { expression: '1+1', returnByValue: true }]
  ] as [string, Record<string, unknown> | undefined][]) {
    assert.deepEqual(validateCdpCommand(method, params), { method, params })
  }

  for (const [method, params] of [
    ['runtime.evaluate', { expression: '1' }],
    ['Browser.close', {}],
    ['Target.createTarget', { url: 'https://example.com' }],
    ['SystemInfo.getInfo', {}],
    ['Extensions.loadUnpacked', { path: '/tmp/evil' }],
    ['Storage.getCookies', {}],
    ['Debugger.enable', {}],
    ['HeapProfiler.takeHeapSnapshot', {}],
    ['IndexedDB.requestData', {}],
    ['CacheStorage.requestCacheNames', {}],
    ['ServiceWorker.stopAllWorkers', {}],
    ['Security.setIgnoreCertificateErrors', { ignore: true }],
    ['IO.read', { handle: '1' }],
    ['Tracing.start', {}],
    ['Accessibility.getFullAXTree', {}],
    ['CSS.enable', {}],
    ['Overlay.enable', {}],
    ['Console.enable', {}],
    ['Log.enable', {}],
    ['Fetch.enable', { patterns: [{ urlPattern: '*' }] }],
    ['DOM.setFileInputFiles', { files: ['/etc/passwd'], backendNodeId: 1 }],
    ['DOM.getFileInfo', { objectId: '1' }],
    ['DOM.getDocument', {}],
    ['DOM.futureUnsafeMethod', {}],
    ['Emulation.setTouchEmulationEnabled', { enabled: true }],
    ['Emulation.setPageScaleFactor', { pageScaleFactor: 2 }],
    ['Input.dispatchDragEvent', { type: 'drop', x: 0, y: 0 }],
    ['Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [] }],
    ['Input.synthesizeScrollGesture', { x: 10, y: 10 }],
    ['Network.getResponseBody', { requestId: '1' }],
    ['Network.getRequestPostData', { requestId: '1' }],
    ['Network.setCacheDisabled', { cacheDisabled: true }],
    ['Network.getAllCookies', {}],
    ['Network.setCookie', { name: 'a', value: 'b', url: 'https://bank.example' }],
    ['Page.navigate', { url: 'https://example.com' }],
    ['Page.createIsolatedWorld', { frameId: '1' }],
    ['Page.close', {}],
    ['Page.setDownloadBehavior', { behavior: 'allow', downloadPath: '/tmp' }],
    ['Page.addScriptToEvaluateOnNewDocument', { source: '1' }],
    ['Runtime.addBinding', { name: 'ok', executionContextId: 1 }],
    ['Runtime.removeBinding', { name: 'ok' }],
    ['Runtime.callFunctionOn', { objectId: '1.1.1', functionDeclaration: 'function(){}' }]
  ] as [string, Record<string, unknown>][]) {
    assert.throws(() => validateCdpCommand(method, params), /not allowed/, method)
  }

  assert.throws(() => validateCdpCommand('not-a-method', {}), /Invalid debugger command/)
  assert.throws(() => validateCdpCommand('Runtime.evaluate', ['bad']), /must be an object/)
})

test('isAllowedCdpEvent enforces an exact case-sensitive allowlist and drops cookie/WebSocket/unlisted events', () => {
  for (const allowed of [
    'Network.requestWillBeSent',
    'Network.responseReceived',
    'Network.loadingFinished',
    'Network.loadingFailed',
    'Page.frameNavigated',
    'Page.javascriptDialogOpening',
    'Page.screencastFrame',
    'Runtime.consoleAPICalled',
    'Runtime.exceptionThrown',
    'Runtime.executionContextCreated',
    'Runtime.executionContextDestroyed',
    'Runtime.executionContextsCleared'
  ]) {
    assert.equal(isAllowedCdpEvent(allowed), true, allowed)
  }

  for (const blocked of [
    'network.requestWillBeSent',
    'Network.requestWillBeSentExtraInfo',
    'Network.responseReceivedExtraInfo',
    'Network.webSocketWillSendHandshakeRequest',
    'Network.webSocketHandshakeResponseReceived',
    'Network.webSocketCreated',
    'Network.webSocketFrameReceived',
    'Console.messageAdded',
    'Log.entryAdded',
    'Fetch.requestPaused',
    'Runtime.bindingCalled',
    'Page.futureUnknownEvent'
  ]) {
    assert.equal(isAllowedCdpEvent(blocked), false, blocked)
  }
})

test('isAllowedExecutionContext isolates other extensions, restricted origins, and unknown isolated worlds', () => {
  const selfId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const otherId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  assert.equal(isAllowedExecutionContext({ id: 1, origin: 'https://example.com', auxData: { isDefault: true } }, selfId), true)
  assert.equal(isAllowedExecutionContext({ id: 2, origin: `chrome-extension://${selfId}`, auxData: { isDefault: false } }, selfId), true)
  assert.equal(isAllowedExecutionContext({ id: 3, origin: `chrome-extension://${otherId}`, auxData: { isDefault: false } }, selfId), false)
  assert.equal(isAllowedExecutionContext({ id: 5, origin: `chrome-extension://${otherId}`, auxData: { isDefault: true } }, selfId), false)
  assert.equal(isAllowedExecutionContext({ id: 6, origin: 'https://chromewebstore.google.com', auxData: { isDefault: true } }, selfId), false)
  assert.equal(isAllowedExecutionContext({ id: 4, origin: 'https://example.com', auxData: { isDefault: false } }, selfId), false)
  assert.equal(isAllowedExecutionContext(undefined, selfId), false)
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
