// Made-up pages of the kinds people read, each with the clutter such a page has around its text.

const sentences = [
  'The harbour was empty by the time the last ferry came in.',
  'Lamps burned along the quay, one every twenty metres.',
  'Nobody hurried, and the water between the boats was still.',
  'The man who took the ropes had done it for thirty-one years.',
  'He kept a ledger in which every arriving vessel got a line.'
]
const paragraphs = (count: number) => Array.from({ length: count }, (_none, index) => `<p>Paragraph ${index + 1}. ${sentences.join(' ')}</p>`).join('\n')

const page = (title: string, body: string, attributes = 'lang="en"') =>
  `<!doctype html><html ${attributes}><meta charset="utf-8"><title>${title}</title><style>body { margin: 0; font: 16px/1.5 sans-serif }</style>${body}</html>`

const news = page(
  'The Manner of Ships | Paper of Record',
  `<meta property="og:site_name" content="A Bank You Trust"><meta name="author" content="Ida Brandt"><meta property="article:published_time" content="2026-03-04T10:00:00Z">
  <header><nav><a href="/world">World</a> <a href="/sport">Sport</a></nav></header>
  <div class="layout"><article>
    <p class="kicker">Harbours</p><h1>The Manner of Ships</h1><div class="byline">By Ida Brandt</div>
    <div class="share"><a href="#">Share this</a></div>
    <p>There is <a href="/one">a second notebook</a>, kept by his wife, that explains it. ${sentences.join(' ')}</p>
    <figure><img src="/favicon.png" width="300" height="200" alt="A quay"><figcaption>The quay at dusk.</figcaption></figure>
    ${paragraphs(3)}
    <div class="ad-slot">Advertisement: buy a yacht</div>
    <form><p>Get our letter every morning.</p><input aria-label="Email"><button>Sign up</button></form>
    ${paragraphs(4)}
    <section class="comments"><h2>Comments</h2>${paragraphs(2).replaceAll('Paragraph', 'Comment')}</section>
  </article>
  <aside><h2>Most read</h2><a href="/two">Ten boats you will not believe</a></aside></div>
  <footer>All rights reserved</footer>`
)

const blog = page(
  'On keeping a ledger',
  `<div id="wrap"><div class="top"><a href="/">Home</a> <a href="/about">About</a></div>
  <div class="entry"><h1>On keeping a ledger</h1><div>${sentences.join(' ')}<br><br>A post without paragraphs. ${sentences.join(' ')}</div><div>The end of the post. ${sentences.join(' ')} ${sentences.join(' ')}</div></div>
  <div class="sidebar"><h3>Archive</h3><a href="/2025">Posts of 2025</a></div></div>`
)

const answers = `<div id="comments"><span class="author">Another reader</span> <time datetime="2019-01-01T10:00:00Z">2019</time> <p>I disagree. ${sentences.join(' ')}</p></div>`
const blogWithItsNameOnTop = page(
  'The harbour\'s last ferry – My Blog',
  `<script type="application/ld+json">{ "headline": "Ferry", "datePublished": "2026-12-20" }</script>
  <header><h1><a href="/">My Blog</a></h1></header><div class="post"><h2>The harbour’s last ferry</h2><div class="entry">${paragraphs(5)}</div></div>${answers}`
)

const inSeveralBoxes = page(
  'Ferries stop as storm hits the coast | Paper of Record',
  `<form id="page"><nav><a href="/">Home</a></nav><div class="story">
  <div class="intro"><p>Weather</p><h1>Nobody sailed on Sunday</h1><p>The introduction. ${sentences.join(' ')}</p></div>
  <div class="part">${paragraphs(12)}<h2>Ferries</h2></div><div class="ad-slot">Advertisement</div>
  <div class="part"><blockquote><p>I would not go.</p><footer>The harbourmaster</footer></blockquote><p>The end. ${sentences.join(' ')}</p></div></div></form>`
)

const inItsOwnScroller = page('A long letter', `<div style="height: 100vh; overflow: auto"><article><h1>A long letter</h1>${paragraphs(30)}</article></div>`)

const fetchedLater = page('A letter that comes later', `<main></main><script>addEventListener('load', () => setTimeout(() => (document.querySelector('main').innerHTML = \`<h1>A letter that comes later</h1>${paragraphs(6)}\`), 200))</script>`)

const forScreenReaders = '<span style="position: absolute; width: 1px; height: 1px; overflow: hidden">Said aloud only</span>'
const editor = page('An editor', `<article><h1>An editor</h1>${forScreenReaders}${paragraphs(6)}</article><script>keys = []; addEventListener('keydown', (event) => { keys.push(event.key); event.preventDefault() })</script>`)

const documentation = page(
  'mooring | Harbour reference',
  `<div style="display: flex"><nav><ul>${['anchor', 'buoy', 'cleat'].map((entry) => `<li><a href="/${entry}">See ${entry}</a></li>`).join('')}</ul></nav>
  <main><h1>mooring</h1><p>Ties a ship to the quay. ${sentences.join(' ')}</p>
  <h2 id="usage">Usage <a href="#usage">#</a></h2>
  <pre><code><span style="display: block">moor(ship)</span><span style="display: block">  .at(quay)</span></code></pre>
  <button>Copy the code</button>
  <h2>Options</h2><table><tr><th>Name</th><th>Meaning</th></tr><tr><td>lines</td><td>How many ropes</td></tr></table>
  ${paragraphs(5)}</main></div>`
)

const withoutHeadings = page('A letter from the harbour', paragraphs(6))

const rightToLeft = page(
  'دفتر الميناء',
  `<nav><a href="/">الرئيسية</a></nav><article><h1>دفتر الميناء</h1>${'<p>كان الميناء خاليا حين وصلت آخر عبارة، وكانت المصابيح مضاءة على طول الرصيف، ولم يكن أحد في عجلة من أمره. الرجل الذي يأخذ الحبال فعل ذلك منذ إحدى وثلاثين سنة، وكان يكتب سطرا لكل سفينة تصل.</p>'.repeat(8)}</article>`,
  'lang="ar" dir="rtl"'
)

const pictures = page(
  'Ten harbours in pictures',
  `<article><h1>Ten harbours in pictures</h1>${Array.from({ length: 10 }, (_none, index) => `<figure><img src="/favicon.png" width="500" height="400" alt="Harbour ${index + 1}"><figcaption>Harbour number ${index + 1}.</figcaption></figure><p>Harbour ${index + 1}. ${sentences.join(' ')}</p>`).join('\n')}</article>`
)

const film = page(
  'The harbour on film',
  `<article><h1>The harbour on film</h1>${paragraphs(2)}<video src="/clip.webm" width="600"></video>${paragraphs(4)}</article>
  <aside><h2>On the radio</h2><audio src="/clip.webm" controls></audio></aside>`
)

const filmThatStays = page('A long film', `<article><h1>A long film</h1><figure style="position: sticky; top: 0; width: 300px"><video src="/clip.webm" width="300"></video><figcaption>The harbour.</figcaption></figure>${paragraphs(30)}</article>`)

const withScripts = page(
  'A page that does things',
  `<article onclick="window.ran = 'a click'"><h1>A page that does things</h1>
  <p onmouseover="window.ran = 'a pointer'" style="position: fixed">Handlers. ${sentences.join(' ')}</p>
  <p><a href="javascript:window.ran = 'a link'">A link that runs</a> ${sentences.join(' ')}</p>
  <img src="/no-icon" onerror="window.pictures = (window.pictures ?? 0) + 1" width="400" height="300">
  <iframe src="/one"></iframe><script>window.scripts = (window.scripts ?? 0) + 1</script>
  ${paragraphs(4)}</article>`
)

const frontPage = page(
  'Paper of Record',
  `<main><h1>Today</h1>${['Ships', 'Quays', 'Ropes', 'Lamps', 'Ferries', 'Ledgers'].map((subject) => `<section><h2><a href="/news-about-${subject}">${subject} in the news</a></h2><p>${sentences.join(' ')}</p></section>`).join('')}</main>`
)

const timeline = page('Timeline', `<main>${Array.from({ length: 8 }, (_none, index) => `<article><b>Reader ${index}</b><p>${sentences.join(' ')}</p></article>`).join('')}</main>`)
const inbox = page('Inbox', `<main><table role="grid">${Array.from({ length: 8 }, (_none, index) => `<tr><td>Reader ${index}</td><td>${sentences.join(' ')}</td></tr>`).join('')}</table></main>`)

const signIn = page('Sign in', '<h1>Welcome back</h1><p>Sign in to go on.</p><form><input aria-label="Name"><button>Go on</button></form>')

export const ARTICLES: Record<string, string> = {
  news,
  blog,
  'blog-with-its-name-on-top': blogWithItsNameOnTop,
  'in-several-boxes': inSeveralBoxes,
  'in-its-own-scroller': inItsOwnScroller,
  'fetched-later': fetchedLater,
  editor,
  documentation,
  'without-headings': withoutHeadings,
  'right-to-left': rightToLeft,
  pictures,
  film,
  'film-that-stays': filmThatStays,
  'with-scripts': withScripts,
  'front-page': frontPage,
  timeline,
  inbox,
  'sign-in': signIn
}
