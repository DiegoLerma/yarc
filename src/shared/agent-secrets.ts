const SECRET_AUTOCOMPLETE = /^cc-|^(current|new)-password$|^one-time-code$/
const SECRET_NAME_TOKEN =
  /^(?:passwords?|passwd|passcode|passphrase|pass|pwd|pin|ssn|card|cardnumber|cardnum|creditcard|creditcardnumber|ccnum|ccnumber|cvv|cvc|cvn|csc|otp|totp|tokens?|accesstoken|secrets?|apikeys?|privatekey|mnemonic|securitycode|verificationcode|newpassword|currentpassword)\d*$/
const SECRET_API_SECOND = /^keys?\d*$/
const SECRET_CC_SECOND = /^(?:number|num|csc|code)\d*$/
const SECRET_CODE_SECOND = /^codes?\d*$/
const SECRET_PRIVATE_SECOND = /^keys?\d*$/
const SECRET_SEED_SECOND = /^phrases?\d*$/
const NON_SECRET_INPUT_TYPES = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'image', 'range', 'color', 'file'])
const SECRET_VALUE_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'listbox'])

export const SECRET_DESCENDANT_SELECTOR =
  'input, textarea, select, [autocomplete*="cc-" i], [autocomplete*="password" i], [autocomplete*="one-time-code" i], [contenteditable], [role]'

export const LIVE_SECRET_PREAMBLE = `
  const attr = (name) => this.getAttribute?.(name) || ''
  const tag = (this.tagName || '').toLowerCase()
  const inputType = String(attr('type') || this.type || '').trim().toLowerCase()
  const secretAutocomplete = new RegExp(${JSON.stringify(SECRET_AUTOCOMPLETE.source)})
  const secretNameToken = new RegExp(${JSON.stringify(SECRET_NAME_TOKEN.source)})
  const secretApiSecond = new RegExp(${JSON.stringify(SECRET_API_SECOND.source)})
  const secretCcSecond = new RegExp(${JSON.stringify(SECRET_CC_SECOND.source)})
  const secretCodeSecond = new RegExp(${JSON.stringify(SECRET_CODE_SECOND.source)})
  const secretPrivateSecond = new RegExp(${JSON.stringify(SECRET_PRIVATE_SECOND.source)})
  const secretSeedSecond = new RegExp(${JSON.stringify(SECRET_SEED_SECOND.source)})
  const nonSecretTypes = new Set(${JSON.stringify([...NON_SECRET_INPUT_TYPES])})
  const valueRoles = new Set(${JSON.stringify([...SECRET_VALUE_ROLES])})
  const hasSecretName = (raw) => {
    const parts = String(raw || '')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
    return parts.some((token, index) => {
      if (secretNameToken.test(token)) return true
      const next = parts[index + 1] || ''
      if (token === 'api' && secretApiSecond.test(next)) return true
      if (token === 'cc' && secretCcSecond.test(next)) return true
      if ((token === 'security' || token === 'verification') && secretCodeSecond.test(next)) return true
      if (token === 'private' && secretPrivateSecond.test(next)) return true
      if (token === 'seed' && secretSeedSecond.test(next)) return true
      return token === 'one' && next === 'time' && secretCodeSecond.test(parts[index + 2] || '')
    })
  }
  const labelledText = (element) => {
    const texts = []
    if (element.labels) {
      for (const label of element.labels) {
        if (label?.textContent) texts.push(label.textContent)
      }
    }
    const labelledBy = element.getAttribute?.('aria-labelledby') || ''
    if (labelledBy) {
      const root = element.getRootNode?.()
      const doc = typeof document !== 'undefined' ? document : undefined
      for (const id of labelledBy.trim().split(/\\s+/)) {
        const target = root?.getElementById?.(id) || doc?.getElementById?.(id)
        if (target?.textContent) texts.push(target.textContent)
      }
    }
    return texts.join(' ')
  }
  const isSecretElement = (element) => {
    if (!element || element.nodeType !== 1) return false
    const elementAttr = (name) => element.getAttribute?.(name) || ''
    const elementTag = (element.tagName || '').toLowerCase()
    const elementType = String(elementAttr('type') || element.type || '').trim().toLowerCase()
    const autocompleteTokens = String(elementAttr('autocomplete') || element.autocomplete || '')
      .toLowerCase()
      .trim()
      .split(/\\s+/)
    if (elementType === 'password' || autocompleteTokens.some((token) => secretAutocomplete.test(token))) return true
    const isControl =
      elementTag === 'input'
        ? !nonSecretTypes.has(elementType)
        : elementTag === 'textarea' ||
          elementTag === 'select' ||
          valueRoles.has(elementAttr('role').trim().toLowerCase()) ||
          (!!element.hasAttribute?.('contenteditable') && elementAttr('contenteditable').trim().toLowerCase() !== 'false')
    return (
      isControl &&
      (hasSecretName(elementAttr('name') || element.name) ||
        hasSecretName(elementAttr('id') || element.id) ||
        hasSecretName(elementAttr('aria-label')) ||
        hasSecretName(elementAttr('placeholder')) ||
        hasSecretName(elementAttr('title')) ||
        hasSecretName(labelledText(element)))
    )
  }
  const hasSecretEditableAncestor = (element) => {
    if (!element?.isContentEditable) return false
    for (let current = element.parentElement; current?.isContentEditable; current = current.parentElement) {
      if (isSecretElement(current)) return true
    }
    return false
  }
  const hasSecretDescendant = (root) => {
    if (!root?.querySelectorAll) return false
    for (const candidate of root.querySelectorAll(secretSelector)) {
      if (isSecretElement(candidate)) return true
    }
    return false
  }
  const liveSecret =
    shouldRedact ||
    isSecretElement(this) ||
    hasSecretEditableAncestor(this) ||
    hasSecretDescendant(this) ||
    hasSecretDescendant(this.shadowRoot)
`

export interface DescribedDomNode {
  localName?: string
  nodeName?: string
  attributes?: string[]
  childNodeCount?: number
  children?: DescribedDomNode[]
  shadowRoots?: DescribedDomNode[]
  contentDocument?: DescribedDomNode
}

/** CDP lists a node's attributes as name, value, name, value… */
export function domAttribute(attributes: string[] | undefined, name: string): string {
  if (!attributes) return ''
  const wanted = name.toLowerCase()
  for (let index = 0; index + 1 < attributes.length; index += 2) {
    if (attributes[index].toLowerCase() === wanted) return attributes[index + 1]
  }
  return ''
}

export function hasSecretIdentifier(raw: string): boolean {
  if (!raw) return false
  const parts = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  return parts.some((token, index) => {
    if (SECRET_NAME_TOKEN.test(token)) return true
    const next = parts[index + 1] ?? ''
    if (token === 'api' && SECRET_API_SECOND.test(next)) return true
    if (token === 'cc' && SECRET_CC_SECOND.test(next)) return true
    if ((token === 'security' || token === 'verification') && SECRET_CODE_SECOND.test(next)) return true
    if (token === 'private' && SECRET_PRIVATE_SECOND.test(next)) return true
    if (token === 'seed' && SECRET_SEED_SECOND.test(next)) return true
    return token === 'one' && next === 'time' && SECRET_CODE_SECOND.test(parts[index + 2] ?? '')
  })
}

function isValueControl(attributes: string[] | undefined, tagName: string): boolean {
  const tag = tagName.toLowerCase()
  if (tag === 'input') return !NON_SECRET_INPUT_TYPES.has(domAttribute(attributes, 'type').trim().toLowerCase())
  if (tag === 'textarea' || tag === 'select' || SECRET_VALUE_ROLES.has(domAttribute(attributes, 'role').trim().toLowerCase())) return true
  const hasContentEditable = !!attributes?.some((entry, index) => index % 2 === 0 && entry.toLowerCase() === 'contenteditable')
  return hasContentEditable && domAttribute(attributes, 'contenteditable').trim().toLowerCase() !== 'false'
}

export function isSecretAttributes(attributes?: string[], tagName = ''): boolean {
  const type = domAttribute(attributes, 'type').trim().toLowerCase()
  const autocompleteTokens = domAttribute(attributes, 'autocomplete').toLowerCase().trim().split(/\s+/)
  if (type === 'password' || autocompleteTokens.some((token) => SECRET_AUTOCOMPLETE.test(token))) return true
  if (!isValueControl(attributes, tagName)) return false
  return (
    hasSecretIdentifier(domAttribute(attributes, 'name')) ||
    hasSecretIdentifier(domAttribute(attributes, 'id')) ||
    hasSecretIdentifier(domAttribute(attributes, 'aria-label')) ||
    hasSecretIdentifier(domAttribute(attributes, 'placeholder')) ||
    hasSecretIdentifier(domAttribute(attributes, 'title'))
  )
}

const nestedNodes = (node: DescribedDomNode): DescribedDomNode[] => [
  ...(node.shadowRoots ?? []),
  ...(node.children ?? []),
  ...(node.contentDocument ? [node.contentDocument] : [])
]

export function nodeHasSecretAttributes(node?: DescribedDomNode): boolean {
  if (!node) return true
  const tag = (node.localName || node.nodeName || '').toLowerCase()
  if (isSecretAttributes(node.attributes, tag)) return true
  if ((tag === 'iframe' || tag === 'frame') && !node.contentDocument) return true
  return nestedNodes(node).some(nodeHasSecretAttributes)
}

/** True when any node in `node`'s tree still has children omitted by a depth-limited CDP describe response. */
export function nodeHasUnexpandedChildren(node?: DescribedDomNode): boolean {
  if (!node) return true
  return (node.childNodeCount ?? 0) > (node.children?.length ?? 0) || nestedNodes(node).some(nodeHasUnexpandedChildren)
}

/** True when a depth-2 describe response contains nested shadow roots or truncated subtrees that require a full-depth check. */
export function nodeNeedsDeepSecretCheck(node?: DescribedDomNode): boolean {
  if (!node) return true
  return !!node.shadowRoots?.length || (node.childNodeCount ?? 0) > (node.children?.length ?? 0) || nestedNodes(node).some(nodeNeedsDeepSecretCheck)
}

/** Resolves which candidate refs must be redacted, failing closed whenever describing a node fails or returns nothing. */
export async function secretRefsFrom(
  candidateRefs: number[],
  describeNode: (backendNodeId: number) => Promise<DescribedDomNode | undefined>
): Promise<Set<number>> {
  const secrets = new Set<number>()
  await Promise.all(
    candidateRefs.map(async (backendNodeId) => {
      try {
        const node = await describeNode(backendNodeId)
        if (nodeHasSecretAttributes(node)) secrets.add(backendNodeId)
      } catch {
        secrets.add(backendNodeId)
      }
    })
  )
  return secrets
}
