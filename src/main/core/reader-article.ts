export interface Article {
  site: string
  title: string
  author?: string
  date?: string
  language: string
  direction: string
  minutes: number
  body: DocumentFragment
  places: { source: Element; copy: Element }[]
}

export interface ArticleTools {
  find(leastLetters: number): Element | undefined
  copy(root: Element): Article
}

/** Runs in the page (reader-scripts.ts sends its source there), so it can use nothing from outside itself. */
export function articleTools(): ArticleTools {
  const CLUTTER =
    'nav, aside, footer:not(blockquote footer), form:not(:has(p + p + p)), button, input, select, textarea, script, style, link, noscript, template, dialog, object, embed, iframe, canvas, svg, body > header, [role=navigation], [role=complementary], [role=banner], [role=contentinfo], [role=dialog], [role=search], [role=toolbar], [aria-hidden=true]'
  const COMMENTS = /(^|[-_ ])(comments?|disqus)([-_ ]|$)/i
  const CLUTTER_NAME =
    /(^|[-_ ])(ads?|advert\w*|ambox|banner|breadcrumbs?|byline|cookies?|editsection|gdpr|hatnote|menu|meta|modal|navbox|newsletter|noprint|pagination|popup|promo|related|recommend\w*|rail|share|sharing|sidebar|social|sponsor\w*|subscribe|toc|toolbar|widget-area|widget_\w+)([-_ ]|$)/i
  const BESIDE_NAME = /(^|[-_ ])(comments?|disqus|related|recommend\w*|sidebar|widget-area|widget_\w+)([-_ ]|$)/i
  const WORKED_IN = '[role=grid], [role=listbox], [role=tree], [role=feed], [role=log]'
  const INLINE = 'a, abbr, b, bdi, cite, code, em, font, i, kbd, mark, q, s, small, span, strong, sub, sup, time, u, var'
  const BLOCK = 'p, div, section, article, h1, h2, h3, h4, h5, h6, ul, ol, dl, blockquote, pre, figure, table, hr'
  const SHORT_PARAGRAPH = 100

  const countLetters = (text: string | null) => (text ?? '').trim().length
  const linkShare = (element: Element) => {
    const links = [...element.querySelectorAll('a')].reduce((sum, link) => sum + countLetters(link.textContent), 0)
    return links / (countLetters(element.textContent) || 1)
  }
  const nodesIn = (element: Element): Iterable<Node> => {
    if (element.shadowRoot) return element.shadowRoot.childNodes
    const given = element instanceof HTMLSlotElement ? element.assignedNodes() : []
    return given.length ? given : element.childNodes
  }
  const namesFor = (element: Element) => `${element.getAttribute('class') ?? ''} ${element.id}`
  const isClutter = (element: Element): boolean => {
    const isHidden = !element.checkVisibility({ visibilityProperty: true }) && !element.closest('details:not([open])')
    const isForScreenReaders = element instanceof HTMLElement && element.offsetWidth === 1 && element.offsetHeight === 1
    if (isHidden || isForScreenReaders || element.matches(CLUTTER)) return true
    const names = namesFor(element)
    if (element.matches('body, main') || element.querySelector('h1')) return false
    return COMMENTS.test(names) || (CLUTTER_NAME.test(names) && (countLetters(element.textContent) < 400 || linkShare(element) > 0.3))
  }

  const runningText = new Map<Node, number>()
  const weigh = (element: Element): number => {
    let own = 0
    let total = 0
    for (const node of nodesIn(element)) {
      if (node instanceof Text) own += countLetters(node.data)
      else if (!(node instanceof Element) || node.localName === 'a') continue
      else if (node.matches(INLINE) && !node.querySelector(BLOCK)) own += countLetters(node.textContent)
      else if (!node.matches(WORKED_IN) && !isClutter(node)) total += weigh(node)
    }
    if (own >= SHORT_PARAGRAPH) total += own
    runningText.set(element, total)
    return total
  }
  const textIn = (node: Node) => runningText.get(node) ?? 0

  const leadsElsewhere = (heading: Element): boolean => {
    const link = heading.closest('a') ?? heading.querySelector('a')
    return !!link?.href && link.pathname !== location.pathname
  }
  const listsArticles = (root: Element): boolean => {
    const headings = [...root.querySelectorAll('h2, h3')]
    const leading = headings.filter(leadsElsewhere).length
    const articles = [...root.querySelectorAll('article, [role=article]')].filter((article) => textIn(article) > 0).length
    return articles > 3 || (leading > 3 && leading > headings.length / 2)
  }

  const find = (leastLetters: number): Element | undefined => {
    if (!(document.body instanceof HTMLBodyElement)) return undefined
    const everything = weigh(document.body)
    if (everything < leastLetters) return undefined
    const marked = [...document.querySelectorAll('article, [role=article], [itemprop=articleBody]')].find((element) => textIn(element) > everything * 0.6)
    let root = marked ?? document.body
    while (!marked) {
      const parts = [...nodesIn(root)].filter((node) => textIn(node) > 0) as Element[]
      const holdsNearlyAll = parts.find((part) => textIn(part) > everything * 0.75)
      const isPartOfIt = (part: Element) => part !== holdsNearlyAll && linkShare(part) < 0.2
      if (!holdsNearlyAll || parts.some(isPartOfIt)) break
      root = holdsNearlyAll
    }
    return listsArticles(root) ? undefined : root
  }

  const KEPT: Record<string, string[]> = {
    a: ['rel', 'referrerpolicy'], abbr: ['title'], b: [], bdi: [], bdo: [], blockquote: [], br: [], caption: [], cite: [], code: [], dd: [], del: [], details: ['open'], dl: [], dt: [], em: [], figcaption: [], figure: [], h2: [], h3: [], h4: [], h5: [], h6: [], hr: [], i: [], ins: [], kbd: [], li: ['value'], mark: [], ol: ['start', 'type', 'reversed'], p: [], pre: [], q: [], s: [], samp: [], small: [], strong: [], sub: [], summary: [], sup: [], table: [], tbody: [], td: ['colspan', 'rowspan'], tfoot: [], th: ['colspan', 'rowspan', 'scope'], thead: [], time: ['datetime'], tr: [], u: [], ul: [], var: []
  }
  const FORMULA = 'math, mrow, mi, mo, mn, ms, mtext, mspace, mfrac, msqrt, mroot, msub, msup, msubsup, munder, mover, munderover, mmultiscripts, mprescripts, mtable, mtr, mtd, mstyle, mpadded, mphantom, menclose, merror, none'
  const FORMULA_ATTRIBUTES = ['display', 'mathvariant', 'stretchy', 'fence', 'separator', 'accent', 'accentunder', 'largeop', 'movablelimits', 'linethickness', 'rowspan', 'columnspan']
  const MAY_BE_EMPTY = 'br, hr, td, th, img, video, audio'
  const ICON = 48

  const withoutNoise = (text?: string | null) => (text ?? '').replace(/\s+/g, ' ').trim()
  const letters = (text: string | null) => (text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  const meta = (...names: string[]) => {
    for (const name of names) {
      const content = document.querySelector<HTMLMetaElement>(`meta[property="${name}"], meta[name="${name}"]`)?.content
      if (content?.trim()) return withoutNoise(content)
    }
  }
  const forSearchEngines = [...document.querySelectorAll('script[type="application/ld+json"]')].flatMap((script) => {
    try {
      const data = JSON.parse(script.textContent ?? '')
      return [data, data['@graph']].flat().filter((entry) => entry?.headline)
    } catch {
      return []
    }
  })[0]

  const siteAddress = () => location.hostname.replace(/^www\./, '') || 'File'
  const titleAround = (root: Element, headline: string): string => {
    const claimed = meta('og:title', 'twitter:title') ?? withoutNoise(document.title)
    const everyClaim = letters(claimed + document.title)
    const nearest = (root.parentElement ?? root).querySelectorAll('h1, h2')[0]
    const headings = [...document.querySelectorAll('h1'), ...(nearest ? [nearest] : [])].filter((heading) => !leadsElsewhere(heading))
    const shown = [headline, ...headings.map(({ textContent }) => withoutNoise(textContent))]
    const agreeing = shown.filter((heading) => letters(heading) && everyClaim.includes(letters(heading)))
    const [longest] = agreeing.sort((one, other) => other.length - one.length)
    return longest || headline || claimed
  }
  const takeOffTitleAndWhatIsAbove = (body: DocumentFragment, title: string) => {
    const heading = [...body.querySelectorAll('h2, h3')].find(({ textContent }) => letters(textContent) === letters(title))
    if (!heading) return title
    const isAbove = (element: Element) => element.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING
    const isBelowText = [...body.querySelectorAll('p, li, pre')].some((element) => countLetters(element.textContent) >= SHORT_PARAGRAPH && isAbove(element))
    const above = document.createRange()
    above.setStart(body, 0)
    above.setEndAfter(heading)
    if (isBelowText) heading.remove()
    else body.prepend(...above.extractContents().querySelectorAll('figure, img:not(figure img)'))
    return withoutNoise(heading.textContent)
  }
  const isBeside = (element: Element, root: Element): boolean =>
    !element.contains(root) && (element.matches('aside, nav') || BESIDE_NAME.test(namesFor(element)) || (!!element.parentElement && isBeside(element.parentElement, root)))
  const findAbout = (root: Element, selector: string) => [...document.querySelectorAll(selector)].find((element) => !isBeside(element, root))
  const authorName = (root: Element) => {
    const [writer] = [forSearchEngines?.author].flat()
    const shown = findAbout(root, '[rel=author], [itemprop=author], .byline, .author')?.textContent
    const name = [meta('author', 'article:author'), writer?.name ?? writer, shown].find((found) => typeof found === 'string' && found.trim() && !/^https?:/.test(found))
    return name && withoutNoise(name).replace(/^by\s+/i, '').slice(0, 80)
  }
  const publishedOn = (root: Element) => {
    const stated = meta('article:published_time', 'date') ?? forSearchEngines?.datePublished ?? findAbout(root, 'time[datetime]')?.getAttribute('datetime')
    const date = new Date(stated ?? NaN)
    // A day without an hour is midnight in London, which is the day before in America.
    const isWholeDay = /^(\d{4}-\d\d-\d\d|.*T00:00(:00(\.0+)?)?(Z|\+00:?00))$/.test(stated)
    return Number.isNaN(date.getTime()) ? undefined : date.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric', timeZone: isWholeDay ? 'UTC' : undefined })
  }
  const minutesToRead = (text: string) => {
    const lettersThatAreWords = text.match(/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/gu)?.length ?? 0
    return Math.max(1, Math.round(text.trim().split(/\s+/).length / 230 + lettersThatAreWords / 500))
  }

  const copyLink = (link: HTMLAnchorElement, copy: HTMLElement) => {
    if (link.hasAttribute('href') && /^(https?|mailto|tel|file):$/.test(link.protocol)) copy.setAttribute('href', link.href)
  }
  const copyPicture = (picture: HTMLImageElement): Node | undefined => {
    const { currentSrc, naturalWidth, naturalHeight, dataset, alt } = picture
    const stillToCome = !currentSrc || currentSrc.startsWith('data:') || naturalWidth === 1
    const address = URL.parse((stillToCome && (dataset.src ?? dataset.lazySrc ?? dataset.original)) || currentSrc || picture.src, document.baseURI)
    if (!stillToCome && naturalWidth < ICON && naturalHeight < ICON) return new Text(alt.length < 5 ? alt : '')
    if (!address || !/^(https?|data|blob|file):$/.test(address.protocol)) return undefined
    const copy = document.createElement('img')
    Object.assign(copy, { referrerPolicy: picture.referrerPolicy, src: address.href, alt, loading: 'lazy' })
    if (!stillToCome) Object.assign(copy, { width: naturalWidth, height: naturalHeight })
    return copy
  }
  const copyRecording = (recording: HTMLMediaElement): Node | undefined => {
    if (!/^(https?|file):/.test(recording.currentSrc)) return undefined
    const copy = document.createElement(recording instanceof HTMLVideoElement ? 'video' : 'audio')
    return Object.assign(copy, { src: recording.currentSrc, controls: true, preload: 'metadata' })
  }

  const copy = (root: Element): Article => {
    const author = authorName(root)
    const places: Article['places'] = []

    const copyInto = (parent: ParentNode, from: Element) => {
      for (const node of nodesIn(from)) {
        if (node instanceof Text) parent.append(node.data)
        else if (node instanceof Element && !isClutter(node)) copyElement(parent, node)
      }
    }
    const copyElement = (parent: ParentNode, element: Element) => {
      if (element instanceof HTMLImageElement) return addCopy(parent, element, copyPicture(element))
      if (element instanceof HTMLMediaElement) return addCopy(parent, element, copyRecording(element))
      if (element instanceof MathMLElement && !element.matches(FORMULA)) return element.localName === 'semantics' && copyInto(parent, element)
      const text = withoutNoise(element.textContent)
      const isAnchorMark = element.localName === 'a' && /^[#¶§]?$/.test(text) && !element.querySelector('img')
      if (isAnchorMark) return
      const made = element instanceof MathMLElement ? document.createElementNS(element.namespaceURI!, element.localName) : elementFor(element)
      if (!made) {
        copyInto(parent, element)
        if (startsNewLine(element) && element.closest('pre') && !endsLine(parent)) parent.append('\n')
        return
      }
      for (const name of [...(KEPT[made.localName] ?? FORMULA_ATTRIBUTES), 'id', 'dir', 'lang']) {
        const value = element.getAttribute(name)
        if (value !== null) made.setAttribute(name, value)
      }
      if (element instanceof HTMLAnchorElement) copyLink(element, made as HTMLElement)
      copyInto(made, element)
      if (made.matches(MAY_BE_EMPTY) || made.textContent?.trim() || made.querySelector(MAY_BE_EMPTY)) addCopy(parent, element, made)
    }
    const startsNewLine = (element: Element) => !/^(inline|contents)/.test(getComputedStyle(element).display)
    const endsLine = ({ lastChild }: ParentNode) => lastChild?.nodeName === 'BR' || !!lastChild?.textContent?.endsWith('\n')
    const elementFor = (element: Element): Element | undefined => {
      if (element.localName === 'h1') return document.createElement('h2')
      if (Object.hasOwn(KEPT, element.localName)) return document.createElement(element.localName)
      const isParagraph = startsNewLine(element) && !element.shadowRoot && !element.querySelector(`${BLOCK}, slot`) && !element.closest('pre') && element.textContent?.trim()
      return isParagraph ? document.createElement('p') : undefined
    }
    const addCopy = (parent: ParentNode, source: Element, made: Node | undefined) => {
      if (!made) return
      parent.append(made)
      if (made instanceof Element && made.matches('p, h2, h3, h4, li, pre, blockquote, figure, img, video, audio, tr')) places.push({ source, copy: made })
    }

    const body = document.createDocumentFragment()
    copyInto(body, root)
    const headline = withoutNoise(places.find(({ source }) => source.localName === 'h1')?.copy.textContent)
    const title = takeOffTitleAndWhatIsAbove(body, titleAround(root, headline))
    const inOrder = places.filter((place) => body.contains(place.copy)).sort((one, other) => (one.copy.compareDocumentPosition(other.copy) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
    const { direction } = getComputedStyle(root)
    const language = root.closest('[lang]')?.getAttribute('lang') ?? ''
    return { site: siteAddress(), title, author, date: publishedOn(root), language, direction, minutes: minutesToRead(body.textContent ?? ''), body, places: inOrder }
  }

  return { find, copy }
}
