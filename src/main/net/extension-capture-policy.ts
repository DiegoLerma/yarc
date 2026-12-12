export function hasAllUrlsPermission(patterns: readonly string[]): boolean {
  let hasHttp = false
  let hasHttps = false
  for (const raw of patterns) {
    const pattern = raw.trim().toLowerCase()
    if (pattern === '<all_urls>' || pattern === '*://*/*') return true
    if (pattern === 'http://*/*') hasHttp = true
    if (pattern === 'https://*/*') hasHttps = true
  }
  return hasHttp && hasHttps
}

export function webOriginOf(rawUrl: string): string | undefined {
  const parsed = URL.parse(rawUrl)
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return undefined
  return parsed.origin
}

export class ActiveTabGrants {
  private readonly grantsByTab = new Map<number, Map<string, string>>()

  grant(extensionId: string, tabId: number, rawUrl: string): boolean {
    const origin = webOriginOf(rawUrl)
    if (!origin) return false
    let byExtension = this.grantsByTab.get(tabId)
    if (!byExtension) {
      byExtension = new Map()
      this.grantsByTab.set(tabId, byExtension)
    }
    byExtension.set(extensionId, origin)
    return true
  }

  has(extensionId: string, tabId: number, rawUrl: string): boolean {
    const origin = webOriginOf(rawUrl)
    if (!origin) return false
    return this.grantsByTab.get(tabId)?.get(extensionId) === origin
  }

  clearTab(tabId: number): void {
    this.grantsByTab.delete(tabId)
  }

  clearExtension(extensionId: string): void {
    for (const [tabId, byExtension] of this.grantsByTab) {
      byExtension.delete(extensionId)
      if (byExtension.size === 0) this.grantsByTab.delete(tabId)
    }
  }
}
