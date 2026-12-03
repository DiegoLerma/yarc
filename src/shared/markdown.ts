// The Markdown a model writes, as a tree the assistant panel draws with React: never HTML, so a reply can't add markup of its own.

export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong'; children: Inline[] }
  | { kind: 'em'; children: Inline[] }
  | { kind: 'link'; href: string; children: Inline[] }

export type Block =
  | { kind: 'p'; inline: Inline[] }
  | { kind: 'h'; inline: Inline[] }
  | { kind: 'ul' | 'ol'; items: Inline[][] }
  | { kind: 'code'; text: string }

const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)|(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])|(?<!\w)_(?!\s)(.+?)(?<!\s)_(?!\w)/g

export function inline(text: string): Inline[] {
  const parts: Inline[] = []
  let at = 0
  for (const match of text.matchAll(INLINE)) {
    if (match.index > at) parts.push({ kind: 'text', text: text.slice(at, match.index) })
    const [, code, strong, label, href, star, underscore] = match
    if (code !== undefined) parts.push({ kind: 'code', text: code })
    else if (strong !== undefined) parts.push({ kind: 'strong', children: inline(strong) })
    else if (label !== undefined) parts.push({ kind: 'link', href, children: inline(label) })
    else parts.push({ kind: 'em', children: inline(star ?? underscore) })
    at = match.index + match[0].length
  }
  if (at < text.length) parts.push({ kind: 'text', text: text.slice(at) })
  return parts
}

const BULLET = /^\s*[-*+]\s+(.*)$/
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/
const HEADING = /^#{1,6}\s+(.*)$/
const FENCE = /^\s*```/

export function markdown(source: string): Block[] {
  const blocks: Block[] = []
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  let paragraph: string[] = []
  const endParagraph = () => {
    if (paragraph.length) blocks.push({ kind: 'p', inline: inline(paragraph.join('\n')) })
    paragraph = []
  }
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (FENCE.test(line)) {
      endParagraph()
      const code: string[] = []
      while (++index < lines.length && !FENCE.test(lines[index])) code.push(lines[index])
      blocks.push({ kind: 'code', text: code.join('\n') })
      continue
    }
    const list = BULLET.test(line) ? 'ul' : NUMBERED.test(line) ? 'ol' : undefined
    if (list) {
      endParagraph()
      const pattern = list === 'ul' ? BULLET : NUMBERED
      let target = blocks.at(-1)
      if (target?.kind !== list) {
        target = { kind: list, items: [] }
        blocks.push(target)
      }
      target.items.push(inline(pattern.exec(line)![1]))
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      endParagraph()
      blocks.push({ kind: 'h', inline: inline(heading[1]) })
    } else if (!line.trim()) endParagraph()
    else paragraph.push(line)
  }
  endParagraph()
  return blocks
}
