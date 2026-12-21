// The MCP server AI apps reach YARC through (issue #149): tools only, JSON responses over Streamable HTTP, on 127.0.0.1 behind a token.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface AgentTool {
  name: string
  description: string
  inputSchema: object
}

export const objectSchema = (properties: object, required: string[] = []) => ({ type: 'object', properties, required })

export type AgentContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: 'image/png' }

export interface AgentToolHost {
  tools(): AgentTool[]
  call(name: string, args: Record<string, unknown>, client: string, clientWaiting: () => boolean): Promise<AgentContent[]>
  sessionsChanged(): void
}

export interface AgentSession {
  client: string
  lastCall: number
}

export const PROTOCOL_VERSIONS: readonly string[] = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const MAX_BODY = 1_000_000

export function negotiatedProtocolVersion(asked: unknown): string {
  const version = typeof asked === 'string' ? asked : ''
  return PROTOCOL_VERSIONS.includes(version) ? version : PROTOCOL_VERSIONS[0]
}

export function isSupportedProtocolVersion(header: string | string[] | undefined): boolean {
  return header === undefined || (typeof header === 'string' && PROTOCOL_VERSIONS.includes(header))
}

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,}$/

export function readOrCreateToken(file: string, fresh = false): string {
  if (!fresh && existsSync(file)) {
    const saved = readFileSync(file, 'utf8').trim()
    if (TOKEN_PATTERN.test(saved)) return saved
  }
  const token = randomBytes(32).toString('base64url')
  writeFileSync(file, token, { mode: 0o600 })
  chmodSync(file, 0o600)
  return token
}

/** Browsers send `Origin` on cross-origin requests and MCP clients don't, so no web page reaches the server; `Host` stops DNS rebinding. */
export function refusal(headers: IncomingMessage['headers'], port: number, token: string): 401 | 403 | undefined {
  if (headers.origin !== undefined) return 403
  if (headers.host !== `127.0.0.1:${port}` && headers.host !== `localhost:${port}`) return 403
  const given = Buffer.from(headers.authorization ?? '')
  const wanted = Buffer.from(`Bearer ${token}`)
  return given.length === wanted.length && timingSafeEqual(given, wanted) ? undefined : 401
}

const rpcResult = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result })
const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })

export class AgentServer {
  readonly sessions = new Map<string, AgentSession>()
  private server: Server | undefined
  private readonly host: AgentToolHost
  private port: number
  private readonly token: string
  private readonly instructions: string
  private readonly fixedClient: string | undefined

  constructor(host: AgentToolHost, port: number, token: string, instructions: string, fixedClient?: string) {
    this.instructions = instructions
    this.host = host
    this.port = port
    this.token = token
    this.fixedClient = fixedClient
  }

  get boundPort(): number {
    return this.port
  }

  listen(): Promise<void> {
    const server = createServer((req, res) => {
      const refused = refusal(req.headers, this.port, this.token)
      if (refused) return res.writeHead(refused).end()
      if (req.url !== '/mcp') return res.writeHead(404).end()
      const sessionId = String(req.headers['mcp-session-id'] ?? '')
      const version = req.headers['mcp-protocol-version']
      if (req.method === 'DELETE') {
        if (!isSupportedProtocolVersion(version)) return res.writeHead(400).end()
        this.endSession(sessionId)
        return res.writeHead(204).end()
      }
      if (req.method !== 'POST') return res.writeHead(405, { Allow: 'POST, DELETE' }).end()
      void this.readBody(req).then(async (body) => {
        if (body === undefined) return res.writeHead(413, { Connection: 'close' }).end(() => req.destroy())
        let message: { id?: unknown; method?: unknown; params?: Record<string, unknown> }
        try {
          message = JSON.parse(body)
        } catch {
          message = null!
        }
        if (!message || typeof message !== 'object' || Array.isArray(message))
          return res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify(rpcError(null, -32700, 'Parse error')))
        if (message.method === 'initialize') {
          if (typeof message.id !== 'string' && typeof message.id !== 'number')
            return res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify(rpcError(null, -32600, 'Invalid Request')))
          const id = randomBytes(16).toString('hex')
          const clientInfo = message.params?.clientInfo as { name?: unknown } | undefined
          const client = this.fixedClient ?? (typeof clientInfo?.name === 'string' ? clientInfo.name.slice(0, 60) : 'An AI app')
          this.sessions.set(id, { client, lastCall: 0 })
          this.host.sessionsChanged()
          const result = {
            protocolVersion: negotiatedProtocolVersion(message.params?.protocolVersion),
            capabilities: { tools: {} },
            serverInfo: { name: 'yarc', version: '1' },
            instructions: this.instructions
          }
          return res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': id }).end(JSON.stringify(rpcResult(message.id, result)))
        }
        if (!isSupportedProtocolVersion(version))
          return res
            .writeHead(400, { 'Content-Type': 'application/json' })
            .end(JSON.stringify(rpcError(message.id, -32600, `Unsupported MCP-Protocol-Version; supported: ${PROTOCOL_VERSIONS.join(', ')}`)))
        const session = this.sessions.get(sessionId)
        if (!session) return res.writeHead(404).end()
        if (message.id === undefined) return res.writeHead(202).end()
        const reply = await this.answer(message as { id: unknown; method?: unknown; params?: Record<string, unknown> }, session, () => !res.destroyed && this.sessions.get(sessionId) === session)
        if (res.destroyed) return
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply))
      }).catch(() => {
        if (!res.headersSent) res.writeHead(500)
        res.end()
      })
    })
    this.server = server
    return new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        server.off('close', onClose)
        reject(err)
      }
      const onClose = () => {
        server.off('error', onError)
        reject(new Error('Server closed before listening.'))
      }
      server.once('error', onError)
      server.once('close', onClose)
      server.listen(this.port, '127.0.0.1', () => {
        server.off('error', onError)
        server.off('close', onClose)
        const address = server.address() as AddressInfo | null
        if (address && typeof address === 'object') this.port = address.port
        resolve()
      })
    })
  }

  close(): void {
    this.server?.close()
    this.server?.closeAllConnections()
    this.server = undefined
    this.sessions.clear()
  }

  private endSession(id: string): void {
    if (this.sessions.delete(id)) this.host.sessionsChanged()
  }

  private async answer(message: { id: unknown; method?: unknown; params?: Record<string, unknown> }, session: AgentSession, clientWaiting: () => boolean): Promise<object> {
    if (message.method === 'ping') return rpcResult(message.id, {})
    if (message.method === 'tools/list') return rpcResult(message.id, { tools: this.host.tools() })
    if (message.method !== 'tools/call') return rpcError(message.id, -32601, 'Method not found')
    const name = String(message.params?.name ?? '')
    if (!this.host.tools().some((tool) => tool.name === name)) return rpcError(message.id, -32602, `Unknown tool: ${name}`)
    session.lastCall = Date.now()
    this.host.sessionsChanged()
    try {
      const args = message.params?.arguments
      const content = await this.host.call(name, args && typeof args === 'object' ? (args as Record<string, unknown>) : {}, session.client, clientWaiting)
      session.lastCall = Date.now()
      return rpcResult(message.id, { content })
    } catch (err) {
      return rpcResult(message.id, { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true })
    }
  }

  private readBody(req: IncomingMessage): Promise<string | undefined> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = []
      let size = 0
      req.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_BODY) {
          chunks.length = 0
          req.pause()
          resolve(undefined)
        } else chunks.push(chunk)
      })
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      req.on('error', () => resolve(undefined))
    })
  }
}
