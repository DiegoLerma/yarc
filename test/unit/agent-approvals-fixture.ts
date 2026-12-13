import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

export async function loadAgentRuntime() {
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'electron') {
        return {
          url: 'data:text/javascript,export class WebContentsView {} export const app = {}, ipcMain = {}, protocol = {}, webContents = {}, BrowserWindow = {}, Menu = {}, session = {}, shell = {}, clipboard = {}, nativeImage = {}, dialog = {}, screen = {}; export default {};',
          shortCircuit: true
        }
      }
      if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[a-z]+$/i.test(specifier) && context.parentURL?.startsWith('file:')) {
        const candidate = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL))
        if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true }
      }
      return nextResolve(specifier, context)
    }
  })
  try {
    const [{ AgentApprovals }, { AgentTools }] = await Promise.all([
      import('../../src/main/features/agent-approvals.ts'),
      import('../../src/main/features/agent-tools.ts')
    ])
    return { AgentApprovals, AgentTools }
  } finally {
    hook.deregister()
  }
}

export async function waitForMicrotaskCondition(check: () => boolean, limit = 25): Promise<void> {
  for (let step = 0; step < limit; step++) {
    if (check()) return
    await Promise.resolve()
  }
  assert.fail('Expected condition was not met within microtask turns')
}

export function makeFakePage(onCommand?: (method: string, params?: Record<string, unknown>) => Promise<unknown> | unknown) {
  const page = new EventEmitter() as EventEmitter & Record<string, unknown>
  const dbg = new EventEmitter() as EventEmitter & Record<string, unknown>
  let attached = false
  Object.assign(dbg, {
    isAttached: () => attached,
    attach: () => { attached = true },
    detach: () => { attached = false },
    sendCommand: async (method: string, params?: Record<string, unknown>) => {
      const result = await onCommand?.(method, params)
      if (result !== undefined) return result
      if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { clientWidth: 800, clientHeight: 600 } }
      return {}
    }
  })
  Object.assign(page, {
    debugger: dbg,
    isDestroyed: () => false,
    isLoading: () => false,
    getURL: () => 'https://start.test/',
    getTitle: () => 'Start',
    loadURL: async () => {}
  })
  return { page: page as unknown as import('electron').WebContents, dbg }
}

export async function grantSite(
  approvals: {
    allow: (...args: unknown[]) => Promise<boolean>
    forPanel: (id: string) => { id: string } | undefined
    current: { id: string } | undefined
    answer: (id: string, ans: string) => void
  },
  url: string,
  spaceId?: string
): Promise<void> {
  const req = approvals.allow({ url, method: 'POST', navigation: true }, 'Survivor', spaceId, false)
  approvals.answer((spaceId ? approvals.forPanel(spaceId) : approvals.current)!.id, 'site')
  assert.equal(await req, true)
}
