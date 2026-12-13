// The MCP server AI apps reach YARC through (issue #149): tools only, JSON responses over Streamable HTTP, on 127.0.0.1 behind a token.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'

export interface AgentTool {
  name: string
  description: string
  inputSchema: object
}

export const objectSchema = (properties: object, required: string[] = []) => ({ type: 'object', properties, required })

export type AgentContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: 'image/png' }

export interface AgentCallContext {
  client: string
  kind: 'external' | 'panel'
  spaceScope?: string
  clientWaiting: () => boolean
}

export interface AgentToolHost {
  tools(): AgentTool[]
  call(name: string, args: Record<string, unknown>, context: AgentCallContext): Promise<AgentContent[]>
  sessionsChanged(): void
}

export interface AgentSession {
  client: string
  kind: 'external' | 'panel'
  spaceScope?: string
  panelToken?: string
  lastCall: number
}

export interface PanelTokenGrant {
  spaceId: string
  clientLabel: string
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

/** Constant-time bearer comparison for a single token string. */
function tokenMatches(authorization: string | undefined, expected: string): boolean {
  const given = Buffer.from(authorization ?? '')
  const wanted = Buffer.from(`Bearer ${expected}`)
  return given.length === wanted.length && timingSafeEqual(given, wanted)
}

/** Browsers send `Origin` on cross-origin requests and MCP clients don't, so no web page reaches the server; `Host` stops DNS rebinding. */
export function refusal(headers: IncomingMessage['headers'], port: number, token: string): 401 | 403 | undefined {
  return authorizeRequest(headers, port, token, new Map()).refused
}

export type AuthOutcome =
  | { refused: 401 | 403 }
  | { refused?: undefined; kind: 'external'; spaceScope?: undefined; clientLabel?: undefined; panelToken?: undefined }
  | { refused?: undefined; kind: 'panel'; spaceScope: string; clientLabel: string; panelToken: string }

/** Authorizes either external AI apps (only while `externalToken` is active) or an ephemeral in-memory panel token scoped to one space. */
export function authorizeRequest(
  headers: IncomingMessage['headers'],
  port: number,
  externalToken: string | undefined,
  panelTokens: ReadonlyMap<string, PanelTokenGrant>
): AuthOutcome {
  if (headers.origin !== undefined) return { refused: 403 }
  if (headers.host !== `127.0.0.1:${port}` && headers.host !== `localhost:${port}`) return { refused: 403 }
  if (externalToken && tokenMatches(headers.authorization, externalToken)) return { kind: 'external' }
  for (const [panelToken, grant] of panelTokens) {
    if (tokenMatches(headers.authorization, panelToken)) return { kind: 'panel', spaceScope: grant.spaceId, clientLabel: grant.clientLabel, panelToken }
  }
  return { refused: 401 }
}

const rpcResult = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result })
const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })

export class AgentServer {
  readonly sessions = new Map<string, AgentSession>()
  private server: Server | undefined
  private readonly host: AgentToolHost
  private readonly port: number
  private externalToken: string | undefined
  private readonly panelTokens = new Map<string, PanelTokenGrant>()
  private readonly instructions: string

  constructor(host: AgentToolHost, port: number, externalToken: string | undefined, instructions: string) {
    this.instructions = instructions
    this.host = host
    this.port = port
    this.externalToken = externalToken
  }

  setExternalToken(token: string | undefined): void {
    const changed = token !== this.externalToken
    this.externalToken = token
    if (changed) {
      for (const [id, session] of this.sessions) if (session.kind === 'external') this.sessions.delete(id)
      this.host.sessionsChanged()
    }
  }

  grantPanelToken(spaceId: string, clientLabel: string): string {
    const token = randomBytes(32).toString('base64url')
    this.panelTokens.set(token, { spaceId, clientLabel })
    return token
  }

  revokePanelToken(token: string): { spaceId: string; spaceEmpty: boolean } | undefined {
    const grant = this.panelTokens.get(token)
    if (!grant) return undefined
    this.panelTokens.delete(token)
    let removed = false
    for (const [id, session] of this.sessions) {
      if (session.panelToken === token) {
        this.sessions.delete(id)
        removed = true
      }
    }
    if (removed) this.host.sessionsChanged()
    let spaceEmpty = true
    for (const remaining of this.panelTokens.values()) {
      if (remaining.spaceId === grant.spaceId) {
        spaceEmpty = false
        break
      }
    }
    return { spaceId: grant.spaceId, spaceEmpty }
  }

  revokePanelTokensForSpace(spaceId: string): number {
    let revoked = 0
    for (const [token, grant] of [...this.panelTokens.entries()]) {
      if (grant.spaceId !== spaceId) continue
      this.revokePanelToken(token)
      revoked++
    }
    return revoked
  }

  get hasExternalToken(): boolean {
    return !!this.externalToken
  }

  get hasPanelTokens(): boolean {
    return this.panelTokens.size > 0
  }

  listen(): Promise<void> {
    const server = createServer((req, res) => {
      const auth = authorizeRequest(req.headers, this.port, this.externalToken, this.panelTokens)
      if (auth.refused) return res.writeHead(auth.refused).end()
      if (req.url !== '/mcp') return res.writeHead(404).end()
      const sessionId = String(req.headers['mcp-session-id'] ?? '')
      const version = req.headers['mcp-protocol-version']
      if (req.method === 'DELETE') {
        if (!isSupportedProtocolVersion(version)) return res.writeHead(400).end()
        const session = this.sessions.get(sessionId)
        if (!session || session.kind !== auth.kind || session.spaceScope !== auth.spaceScope || session.panelToken !== auth.panelToken) return res.writeHead(404).end()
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
          if (
            (auth.kind === 'panel' && !this.panelTokens.has(auth.panelToken)) ||
            (auth.kind === 'external' && (!this.externalToken || !tokenMatches(req.headers.authorization, this.externalToken)))
          )
            return res.writeHead(401).end()
          const id = randomBytes(16).toString('hex')
          const clientInfo = message.params?.clientInfo as { name?: unknown } | undefined
          const fallbackName = typeof clientInfo?.name === 'string' ? clientInfo.name.slice(0, 60) : 'An AI app'
          this.sessions.set(id, {
            client: auth.clientLabel ?? fallbackName,
            kind: auth.kind,
            spaceScope: auth.spaceScope,
            panelToken: auth.panelToken,
            lastCall: 0
          })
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
        if (!session || session.kind !== auth.kind || session.spaceScope !== auth.spaceScope || session.panelToken !== auth.panelToken) return res.writeHead(404).end()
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
      server.once('error', reject)
      server.listen(this.port, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
  }

  close(): void {
    this.server?.close()
    this.server?.closeAllConnections()
    this.server = undefined
    this.panelTokens.clear()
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
      const content = await this.host.call(name, args && typeof args === 'object' ? (args as Record<string, unknown>) : {}, {
        client: session.client,
        kind: session.kind,
        spaceScope: session.spaceScope,
        clientWaiting
      })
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
