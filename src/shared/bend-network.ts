const NOTHING = 'data:,'
const NAME_CHARACTER = /[\w\u0080-￿-]/
const HEX_DIGIT = /[0-9a-f]/i
const SPACE = /\s/

interface Read {
  value: string
  end: number
}

// A CSS escape is a backslash and up to six hex digits (then one space), or a backslash and any other character.
function readEscape(css: string, at: number): Read {
  let end = at + 1
  while (end < css.length && end - at <= 6 && HEX_DIGIT.test(css[end])) end++
  if (end === at + 1) return { value: css[end] ?? '', end: Math.min(css.length, end + 1) }
  const value = String.fromCodePoint(Math.min(0x10ffff, parseInt(css.slice(at + 1, end), 16)) || 0xfffd)
  return { value, end: SPACE.test(css[end] ?? '') ? end + 1 : end }
}

function readName(css: string, at: number): Read {
  let value = ''
  let end = at
  while (end < css.length) {
    if (css[end] === '\\') {
      const escape = readEscape(css, end)
      value += escape.value
      end = escape.end
    } else if (NAME_CHARACTER.test(css[end])) value += css[end++]
    else break
  }
  return { value: value.toLowerCase(), end }
}

function readString(css: string, at: number): Read {
  const quote = css[at]
  let value = ''
  let end = at + 1
  while (end < css.length && css[end] !== quote && css[end] !== '\n') {
    if (css[end] === '\\') {
      const escape = readEscape(css, end)
      value += escape.value
      end = escape.end
    } else value += css[end++]
  }
  return { value, end: css[end] === quote ? end + 1 : end }
}

function readUnquoted(css: string, at: number): Read {
  let value = ''
  let end = at
  while (end < css.length && css[end] !== ')') {
    if (css[end] === '\\') {
      const escape = readEscape(css, end)
      value += escape.value
      end = escape.end
    } else value += css[end++]
  }
  return { value, end }
}

const skipSpace = (css: string, at: number): number => {
  let end = at
  while (end < css.length && SPACE.test(css[end])) end++
  return end
}

export function remoteHost(target: string): string | undefined {
  // Browsers drop tabs and line breaks from a URL, cut control characters and spaces off its ends, and read a backslash as a slash.
  const address = target.replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '').replace(/\\/g, '/')
  if (/^data:/i.test(address) || address.startsWith('#')) return undefined
  const absolute = address.startsWith('//') ? `https:${address}` : /^[a-z][a-z0-9+.-]*:/i.test(address) ? address : undefined
  if (!absolute) return undefined
  return URL.parse(absolute)?.hostname.toLowerCase() ?? ''
}

const allowed = (host: string, hosts: readonly string[]): boolean => !!host && hosts.some((known) => host === known || host.endsWith(`.${known}`))

// A string counts wherever it stands: one kept in a custom property becomes an address once `image-set(var(--x))` uses it.
export function withoutNetwork(styles: string, hosts: readonly string[]): { css: string; removed: string[] } {
  // As a browser reads a stylesheet: every kind of line break is a line feed, which is also what ends an unclosed string.
  const css = styles.replace(/\r\n?|\f/g, '\n')
  const removed = new Set<string>()
  const blocked = (target: string): boolean => {
    const host = remoteHost(target)
    if (host === undefined || allowed(host, hosts)) return false
    removed.add(host || 'an unknown address')
    return true
  }
  let out = ''
  let at = 0
  while (at < css.length) {
    const character = css[at]
    let end = at + 1
    let kept: string | undefined
    if (css.startsWith('/*', at)) {
      const close = css.indexOf('*/', at + 2)
      end = close < 0 ? css.length : close + 2
    } else if (character === '"' || character === "'") {
      const string = readString(css, at)
      end = string.end
      if (blocked(string.value)) kept = `"${NOTHING}"`
    } else if (character === '\\' || NAME_CHARACTER.test(character)) {
      const name = readName(css, at)
      end = name.end
      const isUrl = name.value === 'url' && css[name.end] === '('
      const start = isUrl ? skipSpace(css, name.end + 1) : name.end
      // A quoted address is a string, checked where the scan meets it: a comment may stand between it and the closing bracket.
      if (isUrl && css[start] !== '"' && css[start] !== "'") {
        const target = readUnquoted(css, start)
        end = Math.min(css.length, target.end + 1)
        if (blocked(target.value)) kept = `url(${NOTHING})`
      }
    }
    out += kept ?? css.slice(at, end)
    at = end
  }
  return { css: out, removed: [...removed].sort() }
}
