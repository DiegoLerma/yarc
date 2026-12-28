import type { DisplayMediaRequestHandlerHandlerRequest, Session, Streams } from 'electron'

export type ShareRequest = DisplayMediaRequestHandlerHandlerRequest
export type ShareReply = (streams: Streams | null) => void

export function onShareRequest(session: Session, ask: (request: ShareRequest, reply: ShareReply) => Promise<void>): void {
  // Not macOS's own picker (useSystemPicker) until Electron 46: Electron 45 shows it again whenever a page restarts the capture, as Meet does right after the first pick.
  session.setDisplayMediaRequestHandler((request, reply) => void ask(request, reply))
}
