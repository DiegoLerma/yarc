import type { AskingExtension } from '../../shared/permissions.ts'
import type { FileUse } from './file-access.ts'
import { keysFor, type MediaType, type SiteDecisions } from './site-permissions.ts'

export type { MediaType } from './site-permissions.ts'

/** 'deny' is Not Now (also Escape). 'dismiss' is no answer at all: a page with nowhere to show the prompt. */
export type PromptAnswer = 'allow' | 'deny' | 'dismiss'

export interface PermissionRequest {
  id: string
  profileId: string
  /** Its prompt shows only while that page is on screen. */
  wcId: number
  origin: string
  permission: string
  mediaTypes?: MediaType[]
  /** Its answer is kept with the extension, not with the page it is asked on. */
  extension?: AskingExtension
  file?: FileUse
  pageMustTryAgain?: boolean
}

type Question = Omit<PermissionRequest, 'id'>

/** `byUser` is false when the question went away without an answer. */
type Answered = (allowed: boolean, byUser: boolean) => void

interface Pending extends PermissionRequest {
  callbacks: Answered[]
}

export class PermissionQueue {
  private pending: Pending[] = []
  private nextId = 1
  private onChange: () => void
  private decisionsFor: (profileId: string) => SiteDecisions

  constructor(decisionsFor: (profileId: string) => SiteDecisions, onChange: () => void = () => {}) {
    this.decisionsFor = decisionsFor
    this.onChange = onChange
  }

  decided(profileId: string, origin: string, permission: string, mediaTypes?: MediaType[], wcId?: number, file?: FileUse): boolean | undefined {
    const decisions = this.decisionsFor(profileId)
    if (file) return decisions.files.decided(origin, file)
    const answers = keysFor(permission, mediaTypes).map((key) => decisions.answer(origin, key, wcId))
    if (answers.includes(false)) return false
    if (answers.every((a) => a === true)) return true
    return undefined
  }

  request(req: Question, callback: Answered): void {
    const known = this.answered(req)
    if (known !== undefined) return callback(known, true)
    if (this.joinWaiting(req, callback)) return
    this.pending.push({ ...req, mediaTypes: req.mediaTypes && [...req.mediaTypes], id: String(this.nextId++), callbacks: [callback] })
    this.onChange()
  }

  joinWaiting(req: Question, callback: Answered): boolean {
    const waiting = this.pending.find((pending) => !pending.extension && sameQuestion(pending, req))
    if (!req.pageMustTryAgain) waiting?.callbacks.push(callback)
    return !!waiting
  }

  /** `wcIds`: most important first. */
  next(wcIds: number[]): PermissionRequest | undefined {
    for (const wcId of wcIds) {
      const found = this.pending.find((p) => p.wcId === wcId)
      if (found) return publicPart(found)
    }
    return undefined
  }

  askedByExtension(profileId: string, extensionUrl: string): PermissionRequest | undefined {
    const found = this.pending.find((request) => request.extension && request.profileId === profileId && request.origin === extensionUrl)
    return found && publicPart(found)
  }

  waitingPages(): number[] {
    return [...new Set(this.pending.map((p) => p.wcId))]
  }

  answer(id: string, answer: PromptAnswer): void {
    const req = this.pending.find((p) => p.id === id)
    if (!req) return
    this.pending = this.pending.filter((p) => p !== req)
    const decisions = this.decisionsFor(req.profileId)
    if (req.file && answer !== 'dismiss') decisions.files.note(req.origin, req.file, answer === 'allow')
    for (const key of req.extension || req.file ? [] : keysFor(req.permission, req.mediaTypes)) {
      if (answer === 'allow') decisions.set(req.origin, key, 'allow')
      else if (answer === 'deny') decisions.notNow(req.origin, key, req.wcId)
    }
    for (const cb of req.callbacks) cb(answer === 'allow', answer !== 'dismiss')
    this.settle()
  }

  settle(): void {
    for (const other of [...this.pending]) {
      const known = this.answered(other)
      if (known === undefined) continue
      this.pending = this.pending.filter((p) => p !== other)
      for (const cb of other.callbacks) cb(known, true)
    }
    this.onChange()
  }

  private answered(req: Question): boolean | undefined {
    return req.extension ? undefined : this.decided(req.profileId, req.origin, req.permission, req.mediaTypes, req.wcId, req.file)
  }

  cancel(wcId: number, ...except: string[]): void {
    const gone = this.pending.filter((p) => p.wcId === wcId && !except.includes(p.permission))
    if (!gone.length) return
    this.pending = this.pending.filter((p) => !gone.includes(p))
    for (const req of gone) for (const cb of req.callbacks) cb(false, false)
    this.onChange()
  }
}

function sameQuestion(waiting: Question, asked: Question): boolean {
  return (
    waiting.wcId === asked.wcId &&
    waiting.origin === asked.origin &&
    waiting.permission === asked.permission &&
    sameMedia(waiting.mediaTypes, asked.mediaTypes) &&
    waiting.file?.filePath === asked.file?.filePath &&
    waiting.file?.fileAccessType === asked.file?.fileAccessType
  )
}

function sameMedia(a: MediaType[] = [], b: MediaType[] = []): boolean {
  return a.length === b.length && a.every((t) => b.includes(t))
}

function publicPart(p: Pending): PermissionRequest {
  const { callbacks: _callbacks, ...req } = p
  return req
}
