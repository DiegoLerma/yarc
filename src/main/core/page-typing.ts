// Keyboard typing for AI apps (core/page-control.ts): focuses, clears, types, and commits through CDP while guarding against secret fields, focus hijacks, Stop, and navigation.
import type { WebContents } from 'electron'
import { clickReaches, dispatchNamedKey } from './page-control'
import { centerOf, describeNodeIsSecret, LIVE_SECRET_PREAMBLE, SECRET_DESCENDANT_SELECTOR, withDebugger } from './page-devtools'

const send = (wc: WebContents, method: string, params?: object) => wc.debugger.sendCommand(method, params)
const releaseObject = (wc: WebContents, objectId: string): Promise<unknown> =>
  typeof wc.isDestroyed === 'function' && wc.isDestroyed() ? Promise.resolve() : send(wc, 'Runtime.releaseObject', { objectId }).catch(() => {})

const typingPages = new WeakMap<WebContents, number>()
/** True while `typeInto` is sending CDP focus/key events, so typing never grants the page human pop-up/protocol activation. */
export const isAgentTyping = (wc: WebContents): boolean => (typingPages.get(wc) ?? 0) > 0

export interface TypeOptions {
  clear?: boolean
  commit?: 'tab' | 'enter' | 'blur'
  /** Called before each focus, clear, typing, and commit step so Stop or revoked access aborts without sending further input. */
  assertActive?: () => void
  /** Called if actual keyboard focus lands on a password/payment/OTP control before or during typing; `moved` is true when focus shifted after initial authorization. */
  confirmSecretFocus?: (moved: boolean) => Promise<boolean>
}

const PUNCT_KEYS: Record<string, [string, number]> = { ' ': ['Space', 32], '/': ['Slash', 191], '-': ['Minus', 189], '.': ['Period', 190] }

function keyMeta(character: string): { code?: string; windowsVirtualKeyCode?: number; nativeVirtualKeyCode?: number } {
  const codePoint = character.charCodeAt(0)
  if (character >= '0' && character <= '9') return { code: `Digit${character}`, windowsVirtualKeyCode: codePoint, nativeVirtualKeyCode: codePoint }
  if ((character >= 'a' && character <= 'z') || (character >= 'A' && character <= 'Z')) {
    const upper = character.toUpperCase()
    const keyCode = upper.charCodeAt(0)
    return { code: `Key${upper}`, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode }
  }
  const punct = PUNCT_KEYS[character]
  return punct ? { code: punct[0], windowsVirtualKeyCode: punct[1], nativeVirtualKeyCode: punct[1] } : {}
}

async function withTyping<T>(wc: WebContents, action: () => Promise<T>): Promise<T> {
  typingPages.set(wc, (typingPages.get(wc) ?? 0) + 1)
  try {
    return await action()
  } finally {
    const left = (typingPages.get(wc) ?? 1) - 1
    if (left <= 0) typingPages.delete(wc)
    else typingPages.set(wc, left)
  }
}

const NON_TYPING_INPUT = '/^(button|submit|reset|image|checkbox|radio|hidden|file|range)$/'
const NON_TYPING_ROLE = '/^(button|link|checkbox|radio|switch|tab|menuitem|menuitemcheckbox|menuitemradio|option|slider|treeitem)$/'
const isNonTypingJs = (expr: string) =>
  `((el) => { const tag = (el?.tagName || '').toLowerCase(); const type = String(el?.type || '').toLowerCase(); const role = String(el?.getAttribute?.('role') || '').toLowerCase(); const readonly = !!el?.readOnly || String(el?.getAttribute?.('aria-readonly') || '').toLowerCase() === 'true'; const disabled = !!el?.disabled || String(el?.getAttribute?.('aria-disabled') || '').toLowerCase() === 'true'; return readonly || disabled || tag === 'button' || tag === 'a' || ${NON_TYPING_ROLE}.test(role) || (tag === 'input' && ${NON_TYPING_INPUT}.test(type)) })(${expr})`

const EDITABLE_SHADOW_SELECTOR =
  'textarea, [contenteditable]:not([contenteditable="false" i]), [role="textbox" i], [role="searchbox" i], [role="combobox" i], [role="spinbutton" i], input:not([type="button" i]):not([type="submit" i]):not([type="reset" i]):not([type="image" i]):not([type="checkbox" i]):not([type="radio" i]):not([type="hidden" i]):not([type="file" i]):not([type="range" i])'

async function focusForTyping(wc: WebContents, ref: number, objectId?: string, assertActive?: () => void): Promise<{ focused: boolean; clicked: boolean }> {
  assertActive?.()
  const targetKind = objectId
    ? await send(wc, 'Runtime.callFunctionOn', {
        objectId,
        arguments: [{ value: EDITABLE_SHADOW_SELECTOR }],
        functionDeclaration: `function (editableShadowSelector) {
          if (${isNonTypingJs('this')}) return 'not-editable'
          const tag = (this.tagName || '').toLowerCase()
          const inputType = String(this.type || '').toLowerCase()
          const role = String(this.getAttribute?.('role') || '').toLowerCase()
          if (tag === 'select' || (tag === 'input' && /^(date|time|datetime-local|month|week|color)$/.test(inputType))) return 'picker'
          const editable = tag === 'textarea' || tag === 'input' || this.isContentEditable || /^(textbox|searchbox|combobox|spinbutton)$/.test(role) || !!this.shadowRoot?.querySelector?.(editableShadowSelector)
          return editable ? 'editable' : 'not-editable'
        }`,
        returnByValue: true
      })
        .then((res) => String(res?.result?.value ?? 'not-editable'))
        .catch(() => 'not-editable')
    : 'unknown'
  if (targetKind === 'not-editable') throw new Error(`ref ${ref} is not a text field. Use click or press_key instead.`)
  const center = await centerOf(wc, ref, assertActive).catch(() => { assertActive?.(); return undefined })
  const clicked = targetKind === 'editable' && !!center && (await clickReaches(wc, ref, center, true))
  if (center && clicked) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      assertActive?.()
      await send(wc, 'Input.dispatchMouseEvent', { type, x: center.x, y: center.y, button: 'left', clickCount: 1 })
    }
  }
  assertActive?.()
  await send(wc, 'DOM.focus', { backendNodeId: ref }).catch(async (error) => {
    if (objectId) {
      assertActive?.()
      await send(wc, 'Runtime.callFunctionOn', { objectId, functionDeclaration: 'function () { this.focus?.() }', returnByValue: true }).catch(() => {})
      return
    }
    if (!clicked) throw error
  })
  const focused = objectId
    ? await send(wc, 'Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: `function () {
          const root = this.getRootNode?.()
          const active = root && 'activeElement' in root ? root.activeElement : this.ownerDocument?.activeElement
          return active === this || !!(active && this.contains?.(active)) || !!(active && active.contains?.(this) && this.isContentEditable)
        }`,
        returnByValue: true
      })
        .then((res) => res?.result?.value === true)
        .catch(() => false)
    : false
  if (objectId && !focused) throw new Error(`ref ${ref} could not receive focus for typing. Try a different ref or press_key.`)
  return { focused, clicked }
}

const DEEPEST_ACTIVE_ELEMENT_BODY = `
  let active = document.activeElement
  for (let depth = 0; depth < 16 && active; depth++) {
    if (active.shadowRoot && active.shadowRoot.activeElement) {
      active = active.shadowRoot.activeElement
      continue
    }
    try {
      if (active.contentDocument && active.contentDocument.activeElement) {
        active = active.contentDocument.activeElement
        continue
      }
    } catch {}
    return active
  }
  return null
`

/** Pins the initially focused element and re-checks target identity, secret classification, document identity, and session guard before every clear, keystroke, and commit. */
class FocusGuard {
  private targetObjectId: string | undefined
  private secretApproved = false
  private checkedOnce = false
  private readonly pendingReleases = new Set<Promise<unknown>>()
  private readonly wc: WebContents
  private readonly documentObjectId: string | undefined
  private readonly refObjectId: string | undefined
  private readonly confirmSecretFocus?: (moved: boolean) => Promise<boolean>
  private readonly assertActive?: () => void

  constructor(
    wc: WebContents,
    documentObjectId: string | undefined,
    refObjectId: string | undefined,
    confirmSecretFocus?: (moved: boolean) => Promise<boolean>,
    assertActive?: () => void
  ) {
    this.wc = wc
    this.documentObjectId = documentObjectId
    this.refObjectId = refObjectId
    this.confirmSecretFocus = confirmSecretFocus
    this.assertActive = assertActive
  }

  get verifiedTargetId(): string | undefined {
    return this.targetObjectId
  }

  private releaseLater(objectId: string): void {
    const release = releaseObject(this.wc, objectId)
    this.pendingReleases.add(release)
    void release.finally(() => this.pendingReleases.delete(release))
  }

  private async activeInDocument(verifyTarget = false): Promise<string | undefined> {
    const targetCheck = verifyTarget
      ? `if (ref) { const belongs = !!active && (active === ref || !!ref.contains?.(active) || !!ref.shadowRoot?.contains?.(active) || !!(active.contains?.(ref) && ref.isContentEditable)); if (!belongs || ${isNonTypingJs('active')}) throw new Error('moved') }`
      : ''
    const checkException = (exceptionDetails?: { exception?: { description?: string } }) => {
      throw new Error((exceptionDetails?.exception?.description ?? '').includes('moved') ? 'Focus moved away from the field while typing.' : 'The page navigated while typing.')
    }
    if (this.documentObjectId) {
      let evaluated: { result?: { objectId?: string }; exceptionDetails?: { exception?: { description?: string } } } | undefined
      try {
        evaluated = (await send(this.wc, 'Runtime.callFunctionOn', {
          objectId: this.documentObjectId,
          arguments: verifyTarget && this.refObjectId ? [{ objectId: this.refObjectId }] : [{ value: null }],
          functionDeclaration: `function (ref) { if (document !== this) throw new Error('navigated'); const active = (() => {${DEEPEST_ACTIVE_ELEMENT_BODY}})(); ${targetCheck} return active }`,
          returnByValue: false
        })) as { result?: { objectId?: string }; exceptionDetails?: { exception?: { description?: string } } } | undefined
      } catch {
        throw new Error('The page navigated while typing.')
      }
      if (evaluated?.exceptionDetails) checkException(evaluated.exceptionDetails)
      return evaluated?.result?.objectId
    }
    if (verifyTarget && this.refObjectId) {
      let evaluated: { result?: { objectId?: string }; exceptionDetails?: { exception?: { description?: string } } } | undefined
      try {
        evaluated = (await send(this.wc, 'Runtime.callFunctionOn', {
          objectId: this.refObjectId,
          functionDeclaration: `function () { const ref = this; const active = (() => {${DEEPEST_ACTIVE_ELEMENT_BODY}})(); ${targetCheck} return active }`,
          returnByValue: false
        })) as { result?: { objectId?: string }; exceptionDetails?: { exception?: { description?: string } } } | undefined
      } catch {
        throw new Error('Focus moved away from the field while typing.')
      }
      if (evaluated?.exceptionDetails) checkException(evaluated.exceptionDetails)
      return evaluated?.result?.objectId
    }
    const evaluated = (await send(this.wc, 'Runtime.evaluate', { expression: `(() => {${DEEPEST_ACTIVE_ELEMENT_BODY}})()`, returnByValue: false }).catch(() => undefined)) as { result?: { objectId?: string } } | undefined
    return evaluated?.result?.objectId
  }

  private async activeStatus(objectId: string, verifyNonSecret = false): Promise<'same' | 'moved' | 'secret' | 'navigated'> {
    try {
      const res = (await send(this.wc, 'Runtime.callFunctionOn', {
        objectId,
        arguments: [
          this.documentObjectId ? { objectId: this.documentObjectId } : { value: null },
          { value: verifyNonSecret },
          { value: SECRET_DESCENDANT_SELECTOR }
        ],
        functionDeclaration: `function (initialDoc, verifyNonSecret, secretSelector) {
          if (initialDoc && document !== initialDoc) return 'navigated'
          const active = (() => {${DEEPEST_ACTIVE_ELEMENT_BODY}})()
          if (active === null || active !== this) return 'moved'
          if (verifyNonSecret) {
            const shouldRedact = false
            ${LIVE_SECRET_PREAMBLE}
            if (liveSecret) return 'secret'
          }
          return 'same'
        }`,
        returnByValue: true
      })) as { result?: { value?: string }; exceptionDetails?: unknown } | undefined
      if (res?.exceptionDetails || res?.result?.value === 'navigated') return 'navigated'
      if (res?.result?.value === 'same' || res?.result?.value === 'secret') return res.result.value
      return 'moved'
    } catch {
      return 'navigated'
    }
  }

  async verifySameDocument(): Promise<void> {
    this.assertActive?.()
    if (!this.documentObjectId) return
    let same = false
    try {
      const res = (await send(this.wc, 'Runtime.callFunctionOn', {
        objectId: this.documentObjectId,
        functionDeclaration: 'function () { return document === this }',
        returnByValue: true
      })) as { result?: { value?: boolean }; exceptionDetails?: unknown } | undefined
      same = !res?.exceptionDetails && res?.result?.value === true
    } catch {
      same = false
    }
    this.assertActive?.()
    if (!same) throw new Error('The page navigated while typing.')
  }

  private async approveSecret(objectId: string | undefined, moved: boolean): Promise<void> {
    const allowed = this.confirmSecretFocus ? await this.confirmSecretFocus(moved) : false
    this.assertActive?.()
    if (!allowed) throw new Error('The user didn’t allow typing there.')
    if (objectId) {
      const status = await this.activeStatus(objectId, false)
      this.assertActive?.()
      if (status === 'navigated') throw new Error('The page navigated while typing.')
      if (status !== 'same') throw new Error('Focus moved while waiting for approval.')
    } else {
      const afterObjectId = await this.activeInDocument()
      this.assertActive?.()
      if (afterObjectId) {
        this.releaseLater(afterObjectId)
        throw new Error('Focus moved while waiting for approval.')
      }
    }
    this.secretApproved = true
  }

  async ensureSafe(): Promise<void> {
    this.assertActive?.()
    if (!this.checkedOnce) {
      const activeObjectId = await this.activeInDocument(true)
      this.checkedOnce = true
      let retain = false
      try {
        this.assertActive?.()
        const secret = !activeObjectId || (await describeNodeIsSecret((method, params) => send(this.wc, method, params), { objectId: activeObjectId }))
        this.assertActive?.()
        if (secret) {
          await this.approveSecret(activeObjectId, false)
        } else if (activeObjectId) {
          const status = await this.activeStatus(activeObjectId, true)
          this.assertActive?.()
          if (status === 'navigated') throw new Error('The page navigated while typing.')
          if (status === 'moved') throw new Error('Focus moved away from the field while typing.')
          if (status === 'secret') await this.approveSecret(activeObjectId, true)
        }
        if (activeObjectId) {
          this.targetObjectId = activeObjectId
          retain = true
        }
      } finally {
        if (activeObjectId && !retain) this.releaseLater(activeObjectId)
      }
      return
    }
    if (!this.targetObjectId) {
      const afterObjectId = await this.activeInDocument()
      this.assertActive?.()
      if (afterObjectId) {
        this.releaseLater(afterObjectId)
        throw new Error('Focus moved away from the field while typing.')
      }
      return
    }
    if (this.secretApproved) {
      const status = await this.activeStatus(this.targetObjectId, false)
      this.assertActive?.()
      if (status === 'navigated') throw new Error('The page navigated while typing.')
      if (status !== 'same') throw new Error('Focus moved away from the field while typing.')
      return
    }
    const secret = await describeNodeIsSecret((method, params) => send(this.wc, method, params), { objectId: this.targetObjectId })
    this.assertActive?.()
    const status = await this.activeStatus(this.targetObjectId, !secret)
    this.assertActive?.()
    if (status === 'navigated') throw new Error('The page navigated while typing.')
    if (status === 'moved') throw new Error('Focus moved away from the field while typing.')
    if (secret || status === 'secret') await this.approveSecret(this.targetObjectId, true)
  }

  async release(): Promise<void> {
    if (this.targetObjectId) {
      this.releaseLater(this.targetObjectId)
      this.targetObjectId = undefined
    }
    if (this.pendingReleases.size) await Promise.allSettled([...this.pendingReleases])
  }
}

async function clearField(wc: WebContents, objectId: string | undefined, focusGuard: FocusGuard, assertActive?: () => void): Promise<void> {
  assertActive?.()
  const selected = objectId
    ? await withTyping(wc, () =>
        send(wc, 'Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: `function () {
            this.focus?.()
            if (typeof this.select === 'function') { try { this.select(); return true } catch { return false } }
            if (this.isContentEditable) {
              const selection = window.getSelection()
              if (!selection) return false
              const range = document.createRange()
              range.selectNodeContents(this)
              selection.removeAllRanges()
              selection.addRange(range)
              return true
            }
            return false
          }`,
          returnByValue: true
        })
          .then((res) => res?.result?.value === true)
          .catch(() => false)
      )
    : false
  if (!selected) {
    await focusGuard.ensureSafe()
    await withTyping(wc, async () => {
      assertActive?.()
      await send(wc, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Unidentified', commands: ['selectAll'] }).catch(() => {})
      await focusGuard.verifySameDocument()
      assertActive?.()
      await send(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Unidentified' }).catch(() => {})
    })
    await focusGuard.verifySameDocument()
  }
  await focusGuard.ensureSafe()
  await withTyping(wc, () => dispatchNamedKey(wc, 'Backspace', () => focusGuard.verifySameDocument(), assertActive))
  await focusGuard.verifySameDocument()
  if (objectId) {
    assertActive?.()
    const hasRemaining = await send(wc, 'Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: `function () { const tag = (this.tagName || '').toLowerCase(); return (tag === 'input' || tag === 'textarea') && String(this.value ?? '').length > 0 }`,
      returnByValue: true
    })
      .then((res) => res?.result?.value === true)
      .catch(() => false)
    if (hasRemaining) throw new Error('Could not clear the existing text in this field.')
  }
}

async function moveCaretToEnd(wc: WebContents, objectId: string, assertActive?: () => void): Promise<void> {
  assertActive?.()
  await send(wc, 'Runtime.callFunctionOn', {
    objectId,
    functionDeclaration: `function () {
      if (typeof this.setSelectionRange === 'function' && typeof this.value === 'string') {
        try { this.setSelectionRange(this.value.length, this.value.length) } catch {}
      } else if (this.isContentEditable) {
        const selection = window.getSelection()
        if (!selection) return
        const range = document.createRange()
        range.selectNodeContents(this)
        range.collapse(false)
        selection.removeAllRanges()
        selection.addRange(range)
      }
    }`,
    returnByValue: true
  }).catch(() => {})
}

async function typeKeystrokes(wc: WebContents, text: string, focused: boolean, focusGuard: FocusGuard, assertActive?: () => void): Promise<void> {
  if (!text.length) return
  if (!focused || text.length > 120 || /[\r\n\t]/.test(text)) {
    await focusGuard.ensureSafe()
    await withTyping(wc, () => { assertActive?.(); return send(wc, 'Input.insertText', { text }) })
    await focusGuard.verifySameDocument()
    return
  }
  for (const run of text.match(/[\x20-\x7e]+|[^\x20-\x7e]+/g) ?? []) {
    if (run.charCodeAt(0) >= 0x20 && run.charCodeAt(0) <= 0x7e) {
      for (const character of run) {
        await focusGuard.ensureSafe()
        const meta = keyMeta(character)
        await withTyping(wc, async () => {
          assertActive?.()
          await send(wc, 'Input.dispatchKeyEvent', { type: 'keyDown', key: character, text: character, unmodifiedText: character, ...meta })
          await focusGuard.verifySameDocument()
          assertActive?.()
          await send(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', key: character, ...meta })
        })
        await focusGuard.verifySameDocument()
      }
    } else {
      await focusGuard.ensureSafe()
      await withTyping(wc, () => { assertActive?.(); return send(wc, 'Input.insertText', { text: run }) })
      await focusGuard.verifySameDocument()
    }
  }
}

async function commitField(wc: WebContents, commit: TypeOptions['commit'], objectId: string | undefined, focusGuard: FocusGuard, assertActive?: () => void): Promise<void> {
  if (commit === 'tab') await dispatchNamedKey(wc, 'Tab', () => focusGuard.verifySameDocument(), assertActive)
  else if (commit === 'enter') await dispatchNamedKey(wc, 'Enter', () => focusGuard.verifySameDocument(), assertActive)
  else if (commit === 'blur' && objectId) {
    assertActive?.()
    await send(wc, 'Runtime.callFunctionOn', { objectId, functionDeclaration: 'function () { this.blur?.() }', returnByValue: true }).catch(() => {})
  }
}

export function typeInto(wc: WebContents, ref: number, text: string, options: TypeOptions = {}): Promise<void> {
  return withDebugger(wc, async () => {
    let navigated = false
    const onStartNav = (details: { isMainFrame?: boolean; isSameDocument?: boolean }, _url?: string, isInPlace?: boolean, isMainFrame?: boolean) => {
      const main = typeof details?.isMainFrame === 'boolean' ? details.isMainFrame : !!isMainFrame
      const sameDoc = typeof details?.isSameDocument === 'boolean' ? details.isSameDocument : !!isInPlace
      if (main && !sameDoc) navigated = true
    }
    const onDidNavigate = () => { navigated = true }
    if (typeof wc.on === 'function') {
      wc.on('did-start-navigation', onStartNav)
      wc.on('did-navigate', onDidNavigate)
    }
    const checkActive = () => {
      if (navigated) throw new Error('The page navigated while typing.')
      options.assertActive?.()
    }
    let objectId: string | undefined
    let documentObjectId: string | undefined
    let focusGuard: FocusGuard | undefined
    try {
      checkActive()
      const [resolved, docEval] = await Promise.allSettled([
        send(wc, 'DOM.resolveNode', { backendNodeId: ref }),
        send(wc, 'Runtime.evaluate', { expression: 'document', returnByValue: false })
      ])
      objectId = resolved.status === 'fulfilled' ? (resolved.value as { object?: { objectId?: string } } | undefined)?.object?.objectId : undefined
      documentObjectId = docEval.status === 'fulfilled' ? (docEval.value as { result?: { objectId?: string } } | undefined)?.result?.objectId : undefined
      if (!objectId) throw new Error(`ref ${ref} is no longer on the page. Read the page again for current refs.`)
      focusGuard = new FocusGuard(wc, documentObjectId, objectId, options.confirmSecretFocus, checkActive)
      const { focused, clicked } = await withTyping(wc, () => focusForTyping(wc, ref, objectId, checkActive))
      await focusGuard.ensureSafe()
      const targetObjectId = objectId
      if (options.clear) await clearField(wc, targetObjectId, focusGuard, checkActive)
      else if (targetObjectId && clicked) await withTyping(wc, () => moveCaretToEnd(wc, targetObjectId, checkActive))
      await typeKeystrokes(wc, text, focused, focusGuard, checkActive)
      if (options.commit) {
        await focusGuard.ensureSafe()
        await withTyping(wc, () => commitField(wc, options.commit, focusGuard?.verifiedTargetId ?? objectId, focusGuard!, checkActive))
      }
    } finally {
      if (typeof wc.off === 'function') {
        wc.off('did-start-navigation', onStartNav)
        wc.off('did-navigate', onDidNavigate)
      }
      if (focusGuard) await focusGuard.release()
      if (documentObjectId) await releaseObject(wc, documentObjectId)
      if (objectId) await releaseObject(wc, objectId)
    }
  })
}
