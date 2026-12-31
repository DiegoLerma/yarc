// Electron keeps one listener per event and session, so everything with a say in a page's requests is asked here, in turn.
import type { HeadersReceivedResponse, Session } from 'electron'
import { mayLeaveFor } from '../core/leave-page'
import { perf } from '../core/perf'
import type { AdBlock } from './adblock'
import { netRulesFor } from './declarative-net-request'

type Heard = 'none' | 'frames' | 'all'

const filterFor = (heard: Heard) => ({ urls: ['<all_urls>'], ...(heard === 'frames' && { types: ['mainFrame' as const, 'subFrame' as const] }) })

export class Requests {
  private readonly heardBySession = new Map<Session, { requests: Heard; headers: Heard }>()
  private readonly adblock: AdBlock

  constructor(adblock: AdBlock) {
    this.adblock = adblock
    adblock.onSwitched = () => {
      for (const session of this.heardBySession.keys()) this.refresh(session)
    }
  }

  attach(session: Session): void {
    if (this.heardBySession.has(session)) return
    this.heardBySession.set(session, { requests: 'none', headers: 'none' })
    this.refresh(session)
  }

  detach(session: Session): void {
    if (!this.heardBySession.delete(session)) return
    session.webRequest.onBeforeRequest(null)
    session.webRequest.onHeadersReceived(null)
  }

  /** Hears only what somebody needs: every request heard costs a round trip through main. */
  refresh(session: Session): void {
    const heard = this.heardBySession.get(session)
    if (!heard) return
    const rules = netRulesFor(session)?.ruleState
    // Frames always: leaving a page may have to wait for an answer.
    const requests = this.adblock.enabled || rules?.hasRules ? 'all' : 'frames'
    // Ghostery's onHeadersReceived only adds CSP directives on frames.
    const headers = rules?.hasResponseHeaders ? 'all' : this.adblock.enabled ? 'frames' : 'none'
    if (requests !== heard.requests) this.hearRequests(session, requests)
    if (headers !== heard.headers) this.hearHeaders(session, headers)
    this.heardBySession.set(session, { requests, headers })
  }

  private hearRequests(session: Session, heard: Heard): void {
    session.webRequest.onBeforeRequest(filterFor(heard), async (details, callback) => {
      if (!(await mayLeaveFor(details))) return callback({ cancel: true })
      await this.adblock.waitForSavedLists
      const byExtension = netRulesFor(session)?.beforeRequest(details)
      if (byExtension) return callback(byExtension)
      this.adblock.beforeRequest(details, callback)
    })
  }

  private hearHeaders(session: Session, heard: Heard): void {
    if (heard === 'none') return session.webRequest.onHeadersReceived(null)
    session.webRequest.onHeadersReceived(filterFor(heard), (details, callback) => {
      perf?.add('response headers hook', 1)
      const netRules = netRulesFor(session)
      const done = netRules ? (response: HeadersReceivedResponse) => callback(netRules.headersReceived(details, response)) : callback
      this.adblock.headersReceived(details, done)
    })
  }
}
