import type { Debugger, WebContents } from 'electron'
import { logError } from './log'
import { withDebugger } from './page-devtools'

type Send = (method: string, params?: object) => Promise<any>

interface FrameFound {
  context: { id: number; auxData: { isDefault: boolean } }
  targetInfo: { type: string }
  sessionId: string
}

// Tracks a site never touched aren't JavaScript objects yet: they are only found in their stream, and that perhaps only in its player.
const END_TRACKS = `function (streams, source) {
  const instances = (found) => found.filter((object) => !Object.hasOwn(object, 'constructor'))
  const played = [...document.querySelectorAll('audio, video')].map((player) => player.srcObject).filter((stream) => stream instanceof MediaStream)
  const tracks = new Set([...instances(this), ...[...instances(streams), ...played].flatMap((stream) => stream.getTracks())])
  for (const track of tracks) {
    if (track.readyState === 'ended' || track.getSettings().deviceId !== source) continue
    track.stop()
    track.dispatchEvent(new Event('ended'))
  }
}`

/** What a site's tracks call the tab they show, also once that tab went to another address. */
export const captureSource = ({ mainFrame }: WebContents): string => `web-contents-media-stream://${mainFrame.processId}:${mainFrame.routingId}`

/** Ends what a page and its frames capture of `source`, and lets them know as a browser's own Stop does. */
export function stopCaptures(wc: WebContents, source: string): Promise<void> {
  return withDebugger(wc, () => stopInProcess(wc.debugger, source)).catch((err) => logError('sharing: stop', err))
}

/** `session`: another site's frame runs in a process of its own, which DevTools' protocol reaches through a session of its own. */
async function stopInProcess(devtools: Debugger, source: string, session?: string): Promise<void> {
  const send: Send = (method, params = {}) => devtools.sendCommand(method, params, session)
  const followFrames = (autoAttach: boolean) => send('Target.setAutoAttach', { autoAttach, waitForDebuggerOnStart: false, flatten: true })
  const frames: number[] = []
  const otherProcesses: string[] = []
  const listen = (_event: unknown, method: string, found: FrameFound, from: string) => {
    if ((from || undefined) !== session) return
    if (method === 'Runtime.executionContextCreated' && found.context.auxData.isDefault) frames.push(found.context.id)
    if (method === 'Target.attachedToTarget' && found.targetInfo.type === 'iframe') otherProcesses.push(found.sessionId)
  }
  devtools.on('message', listen)
  await Promise.all([send('Runtime.enable'), followFrames(true)])
  devtools.off('message', listen)
  await Promise.allSettled([...frames.map((frame) => endTracks(send, frame, source)), ...otherProcesses.map((process) => stopInProcess(devtools, source, process))])
  await Promise.all([send('Runtime.disable'), followFrames(false)])
}

async function endTracks(send: Send, frame: number, source: string): Promise<void> {
  const findAll = async (type: string) => {
    const { result: prototype } = await send('Runtime.evaluate', { expression: `${type}.prototype`, contextId: frame })
    return (await send('Runtime.queryObjects', { prototypeObjectId: prototype.objectId })).objects.objectId as string
  }
  const tracks = await findAll('MediaStreamTrack')
  const streams = await findAll('MediaStream')
  await send('Runtime.callFunctionOn', { objectId: tracks, functionDeclaration: END_TRACKS, arguments: [{ objectId: streams }, { value: source }] })
}
