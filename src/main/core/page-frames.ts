// A page's frames, for what YARC asks through the DevTools protocol: a frame of another site runs in a process of its own and answers only on a session of its own.
import type { WebContents } from 'electron'
import { FRAME_ROLES, siteAddress, type AxNode } from '../../shared/agent'

export type Send = (method: string, params?: object) => ReturnType<Electron.Debugger['sendCommand']>

export interface Point {
  x: number
  y: number
}

/** A frame in another process than its parent's, with the frames of its own site inside it. */
export interface FrameSession {
  sessionId: string
  frameId: string
  url: string
  /** Undefined for a frame whose parent is in the page's own process. */
  parent?: FrameSession
  ordinal: number
}

type FramePreparation = (frame: FrameSession) => Promise<unknown>

interface PageFrames {
  bySession: Map<string, FrameSession>
  settingUp: Set<Promise<void>>
  preparations: Set<FramePreparation>
  watching: Promise<unknown>
  stop: () => void
}

// A new frame waits for `Runtime.runIfWaitingForDebugger`, so the request guard is on it before its first request. No filter for frames only: Chromium makes a new worker wait too, and one the filter leaves out is never told to go on.
const AUTO_ATTACH = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }
const NO_AUTO_ATTACH = { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }
const MAX_FRAMES = 30
// Chromium numbers a process's nodes in 31 bits, starting again in every process: a ref in a frame session carries the frame's ordinal above them.
const REF_SPAN = 2 ** 31

const pageFrames = new WeakMap<WebContents, PageFrames>()
const users = new WeakMap<WebContents, number>()
const ordinals = new WeakMap<WebContents, Map<string, number>>()

export const sendTo =
  (wc: WebContents, frame?: FrameSession): Send =>
  (method, params) =>
    wc.debugger.sendCommand(method, params, frame?.sessionId)

/** The same for a frame every time it is read, so a ref from `read_page` still names its node in the next call's debugger session. */
function ordinalOf(wc: WebContents, frameId: string): number {
  const known = ordinals.get(wc) ?? new Map<string, number>()
  ordinals.set(wc, known)
  if (!known.has(frameId)) known.set(frameId, known.size + 1)
  return known.get(frameId)!
}

async function setUp(wc: WebContents, frames: PageFrames, frame: FrameSession): Promise<void> {
  const send = sendTo(wc, frame)
  for (const prepare of frames.preparations) await prepare(frame)
  await send('Target.setAutoAttach', AUTO_ATTACH)
  await send('Runtime.runIfWaitingForDebugger')
}

function watch(wc: WebContents): PageFrames {
  const frames: PageFrames = { bySession: new Map(), settingUp: new Set(), preparations: new Set(), watching: Promise.resolve(), stop: () => {} }
  const forget = (sessionId: string): void => {
    frames.bySession.delete(sessionId)
    for (const frame of [...frames.bySession.values()]) if (frame.parent?.sessionId === sessionId) forget(frame.sessionId)
  }
  const onMessage = (_event: unknown, method: string, params: { sessionId: string; targetInfo: { targetId: string; type: string; url: string } }, parentSessionId?: string): void => {
    if (method === 'Target.detachedFromTarget') return forget(params.sessionId)
    if (method === 'Target.targetInfoChanged') {
      for (const frame of frames.bySession.values()) if (frame.frameId === params.targetInfo.targetId) frame.url = params.targetInfo.url
      return
    }
    if (method !== 'Target.attachedToTarget') return
    const { targetId, type, url } = params.targetInfo
    // Not a frame but a worker. Its session is kept: Electron 45 crashes on Target.detachFromTarget for one.
    if (type !== 'iframe') return void wc.debugger.sendCommand('Runtime.runIfWaitingForDebugger', undefined, params.sessionId).catch(() => {})
    const frame: FrameSession = { sessionId: params.sessionId, frameId: targetId, url, parent: frames.bySession.get(parentSessionId ?? ''), ordinal: ordinalOf(wc, targetId) }
    frames.bySession.set(frame.sessionId, frame)
    // A frame that couldn't be set up is left waiting: its requests would go unwatched.
    const settingUp = setUp(wc, frames, frame).catch(() => {})
    frames.settingUp.add(settingUp)
    void settingUp.then(() => frames.settingUp.delete(settingUp))
  }
  const stop = (): void => {
    pageFrames.delete(wc)
    wc.debugger.off('message', onMessage)
    wc.debugger.off('detach', stop)
  }
  frames.stop = stop
  wc.debugger.on('message', onMessage)
  wc.debugger.on('detach', stop)
  pageFrames.set(wc, frames)
  frames.watching = sendTo(wc)('Target.setAutoAttach', AUTO_ATTACH).catch((err) => {
    stop()
    throw err
  })
  return frames
}

// The debugger can stay attached for another reason (a Bend's colour scheme): with the sessions kept, every new frame and worker of the tab would go on waiting for YARC.
function letGoWhenUnused(wc: WebContents): void {
  const frames = pageFrames.get(wc)
  if (!frames || frames.preparations.size || users.get(wc)) return
  if (wc.isDestroyed()) return void pageFrames.delete(wc)
  frames.stop()
  if (wc.debugger.isAttached()) void sendTo(wc)('Target.setAutoAttach', NO_AUTO_ATTACH).catch(() => {})
}

/** Counts a caller that may ask for the page's frames. Once the last one is done (call what this returns) and nothing prepares new frames, their sessions end. */
export function useFrames(wc: WebContents): () => void {
  users.set(wc, (users.get(wc) ?? 0) + 1)
  return () => {
    users.set(wc, users.get(wc)! - 1)
    letGoWhenUnused(wc)
  }
}

/** The page's frames in other processes, nested ones included, each with its session; they last until the debugger detaches or nobody uses them. Call inside `withDebugger`. */
export async function frameSessions(wc: WebContents): Promise<FrameSession[]> {
  const frames = pageFrames.get(wc) ?? watch(wc)
  await frames.watching
  while (frames.settingUp.size) await Promise.all(frames.settingUp)
  return [...frames.bySession.values()]
}

/** The frame sessions already set up, for a caller that can't wait. */
export const knownFrameSessions = (wc: WebContents): FrameSession[] => [...(pageFrames.get(wc)?.bySession.values() ?? [])]

/** `prepare` runs for every frame session the page has, and for each new one before its first request, until the returned function is called or the debugger detaches. Call with the debugger held. */
export async function prepareFrames(wc: WebContents, prepare: FramePreparation): Promise<() => void> {
  const frames = pageFrames.get(wc) ?? watch(wc)
  frames.preparations.add(prepare)
  // One that can't be prepared has gone since.
  await Promise.all((await frameSessions(wc)).map((frame) => prepare(frame).catch(() => {})))
  return () => {
    frames.preparations.delete(prepare)
    letGoWhenUnused(wc)
  }
}

export interface PageNode {
  ref: number
  backendNodeId: number
  send: Send
  frame?: FrameSession
}

/** The node a ref names, with the session that knows it. Call inside `withDebugger`. */
export async function nodeAt(wc: WebContents, ref: number): Promise<PageNode> {
  const ordinal = Math.floor(ref / REF_SPAN)
  if (!ordinal) return { ref, backendNodeId: ref, send: sendTo(wc) }
  const frame = (await frameSessions(wc)).find((candidate) => candidate.ordinal === ordinal)
  if (!frame) throw new Error(`ref ${ref} is in a frame that isn't on the page any more. Read the page again.`)
  return { ref, backendNodeId: ref % REF_SPAN, send: sendTo(wc, frame), frame }
}

/** The address of the document a node is in, to the nearest frame with a process of its own; one with no site of its own (a srcdoc) has its parent's. */
export const documentUrl = (wc: WebContents, frame?: FrameSession): string => (frame ? (siteAddress(frame.url) ?? documentUrl(wc, frame.parent)) : wc.getURL())

interface FrameBox {
  content: number[]
  border: number[]
  width: number
  height: number
}

/** A point in a frame's viewport as one in its parent's. The box's corners are where the frame is drawn and its width and height how it is laid out: a page can scale or turn a frame. */
function throughFrame({ content, border, width, height }: FrameBox, point: Point): Point {
  const across = { x: (border[2] - border[0]) / (width || 1), y: (border[3] - border[1]) / (width || 1) }
  const down = { x: (border[6] - border[0]) / (height || 1), y: (border[7] - border[1]) / (height || 1) }
  return { x: content[0] + across.x * point.x + down.x * point.y, y: content[1] + across.y * point.x + down.y * point.y }
}

/** A point in a frame's viewport as a point in the page's, each frame on the way scrolled until the point shows. */
export async function pointInPage(wc: WebContents, frame: FrameSession | undefined, point: Point): Promise<Point> {
  if (!frame) return point
  const send = sendTo(wc, frame.parent)
  await send('DOM.getDocument', { depth: 0 })
  const { backendNodeId } = await send('DOM.getFrameOwner', { frameId: frame.frameId })
  const box = async (): Promise<FrameBox> => (await send('DOM.getBoxModel', { backendNodeId })).model
  const { content, border } = await box()
  await send('DOM.scrollIntoViewIfNeeded', { backendNodeId, rect: { x: content[0] - border[0] + point.x, y: content[1] - border[1] + point.y, width: 1, height: 1 } })
  return pointInPage(wc, frame.parent, throughFrame(await box(), point))
}

/** The page's accessibility tree with every shown frame's tree under its iframe: Chromium gives one per document. A node's id is unique in the result, and its `backendDOMNodeId` is its ref. Call inside `withDebugger`. */
export async function treeWithFrames(wc: WebContents): Promise<AxNode[]> {
  const sessions = await frameSessions(wc).catch((): FrameSession[] => [])
  let documents = 0
  let framesRead = 0
  const treeOf = async (frame?: FrameSession, frameId?: string): Promise<AxNode[]> => {
    const prefix = documents++ ? `${documents}:` : ''
    const send = sendTo(wc, frame)
    const { nodes } = (await send('Accessibility.getFullAXTree', frameId ? { frameId } : undefined)) as { nodes: AxNode[] }
    const named = (id: string) => prefix + id
    const tree: AxNode[] = nodes.map((node) => ({
      ...node,
      nodeId: named(node.nodeId),
      parentId: node.parentId && named(node.parentId),
      childIds: node.childIds?.map(named),
      backendDOMNodeId: node.backendDOMNodeId && (frame ? frame.ordinal * REF_SPAN + node.backendDOMNodeId : node.backendDOMNodeId)
    }))
    const inside = async (iframe: AxNode): Promise<AxNode[]> => {
      const owner = (await send('DOM.describeNode', { backendNodeId: iframe.backendDOMNodeId! % REF_SPAN })).node as { frameId?: string; contentDocument?: object }
      const session = sessions.find((candidate) => candidate.frameId === owner.frameId)
      if (!session && !owner.contentDocument) return []
      const content = await (session ? treeOf(session) : treeOf(frame, owner.frameId))
      const roots = content.filter((node) => !node.parentId)
      for (const root of roots) root.parentId = iframe.nodeId
      iframe.childIds = roots.map((root) => root.nodeId)
      if (!iframe.name?.value) iframe.name = roots[0]?.name
      return content
    }
    const shownFrames = tree.filter((node) => !node.ignored && FRAME_ROLES.has(String(node.role?.value)) && node.backendDOMNodeId).slice(0, Math.max(0, MAX_FRAMES - framesRead))
    framesRead += shownFrames.length
    // A frame that left while it was read is left out.
    const framed = await Promise.all(shownFrames.map((iframe) => inside(iframe).catch((): AxNode[] => [])))
    return [...tree, ...framed.flat()]
  }
  return treeOf()
}
