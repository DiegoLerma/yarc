// Amatista on the same 160-unit artboard as build/icon.svg. All geometry below is in Y coordinates.
const arms = 'M19 19C31 44 37 54 50 58C63 54 69 44 81 19'
const stem = 'M50 59V83'
const star = 'M0 -12.5 1.94 -2.08 8.1 0 1.94 1.94 0 8.05 -1.94 1.94 -8.1 0 -1.94 -2.08Z'
const leftEdge = `M28.6792 14.9001
  C31.0512 19.8365 33.1624 24.1219 35.0915 27.7937
  C37.0193 31.4654 38.7666 34.5205 40.3782 36.9979
  C41.9895 39.4788 43.4588 41.3716 44.8162 42.8067
  C46.1802 44.2456 47.4135 45.2382 48.7337 46.0487
  C47.17 45.6441 45.5653 44.966 43.8911 43.6808
  C42.2213 42.4045 40.5204 40.5265 38.869 37.9789
  C37.2116 35.4347 35.6072 32.2341 33.9648 28.3856
  C32.3181 24.5369 30.6259 20.0407 28.6792 14.9001Z`
const rightEdge = `M71.3208 14.9001
  C68.9785 19.775 66.8899 24.0154 64.9805 27.6564
  C63.072 31.2976 61.3406 34.3371 59.7423 36.8119
  C58.1442 39.2899 56.6848 41.1939 55.3363 42.6438
  C53.9817 44.098 52.7569 45.1071 51.4633 45.9264
  C52.9479 45.416 54.4596 44.6444 56.0513 43.308
  C57.6389 41.979 59.274 40.088 60.9018 37.5602
  C62.5341 35.0355 64.1555 31.8858 65.8447 28.1095
  C67.5375 24.3334 69.3045 19.9317 71.3208 14.9001Z`
const indigo = ['#4b6bf7', '#2735bd', '#161052']

type Stops = [offset: number, colour: string, opacity?: number][]
const round = (n: number) => Number(n.toFixed(4))
const mix = (a: number, b: number, amount: number) => round(a + amount * (b - a))

function fade(value: number, from: number, to: number): number {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)))
  return t * t * (3 - 2 * t)
}

function blend(from: string, to: string, amount: number): string {
  const channel = (colour: string, i: number) => parseInt(colour.slice(i, i + 2), 16)
  return '#' + [1, 3, 5].map(i => Math.round(mix(channel(from, i), channel(to, i), amount)).toString(16).padStart(2, '0')).join('')
}

function stops(colours: Stops, light = 1): string {
  return colours.map(([offset, colour, opacity = 1]) =>
    `<stop offset="${offset}" stop-color="${colour}" stop-opacity="${round(opacity * light)}"/>`
  ).join('\n')
}

function radial(id: string, x: number, y: number, radius: number, colours: Stops, extra = '', light = 1): string {
  return `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${round(x)}" cy="${round(y)}" r="${radius}" ${extra}>
${stops(colours, light)}
</radialGradient>`
}

function linear(id: string, [x1, y1, x2, y2]: number[], colours: Stops): string {
  return `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">
${stops(colours)}
</linearGradient>`
}

function circle(x: number, y: number, radius: number, fill: string, opacity = 1): string {
  return `<circle cx="${round(x)}" cy="${round(y)}" r="${radius}" fill="${fill}" opacity="${round(opacity)}"/>`
}

function stroke(path: string, paint: string, opacity = 1): string {
  return `<path d="${path}" stroke="url(#${paint})" fill="none" stroke-width="21" opacity="${round(opacity)}"/>`
}

const outline = `<path d="${arms}${stem}" stroke="white" fill="none" stroke-width="27.7"/>`

// The sun warms the inner edges of the Y as it moves. Its halo fades before the star appears.
function halo(hour: number, x: number, y: number) {
  if (hour <= 5 || hour >= 18) return { defs: '', glow: '', reflection: '', face: '' }
  const elevation = fade(hour, 6, 12) * (1 - fade(hour, 12, 17.25))
  const power = 0.83 * fade(hour, 5, 7) * (1 - fade(hour, 15.5, 18))
  const sun = fade(hour, 5, 6.5) * (1 - fade(hour, 16.25, 18))
  const daylight = fade(hour, 6, 8) * (1 - fade(hour, 15, 17.5))
  const glowX = x - 1.2 * (1 - daylight)
  const colour = (low: string, noon: string) => blend(low, noon, elevation)
  const haze = (c: string, a: number): Stops => [[0.05, c, a], [0.54, c, a * 0.8], [0.78, c, a * 0.26], [0.93, c, a * 0.07], [1, c, 0]]
  const defs = [
    radial('sunlight', x, y, 13.54, [
      [0, colour('#fff6af', '#fffdbd')], [0.36, colour('#ffdf68', '#fff47d')], [0.62, colour('#ffb632', '#ffdc36')],
      [0.88, colour('#ff8d18', '#ffb220')], [1, colour('#fa5f16', '#ff9013')]
    ], `fx="${round(x + (x - 50) * 0.28)}" fy="${round(y + 4.45)}"`),
    radial('aura', glowX, y + 1.6, 39.8, [
      [0, '#fffde2'], [0.3, '#fffbd6'], [0.4, colour('#ffd479', '#fff5b8')], [0.49, colour('#ff9957', '#ffbc51'), 0.96],
      [0.59, colour('#ff6e85', '#ff9064'), 0.83], [0.7, '#fa70b5', 0.61], [0.84, '#d26ff8', 0.29], [1, '#9146ed', 0]
    ]),
    radial('shade', x, y + 1, 49, [
      [0, '#271071', 0], [0.63, '#281473', 0], [0.8, '#381576', 0.12], [0.96, '#210d59', 0.31], [1, '#190645', 0.32]
    ]),
    radial('bounce', 50 + 0.43 * (x - 50), y + 26, 19, [
      [0, colour('#ff9f62', '#ffc268'), 0.58], [0.27, '#ff9586', 0.34], [0.74, '#e262ff', 0.1], [1, '#bf62ff', 0]
    ]),
    radial('edge', glowX, y + 3, 31, [
      [0, '#fffece'], [0.43, '#fff9d3'], [0.6, colour('#ffe0af', '#ffef98'), 0.95], [0.81, colour('#ffc28b', '#ffd780'), 0.83], [1, '#ffc167', 0]
    ]),
    radial('radiance', x, y + 3, 22.9, haze(colour('#ff9331', '#ffc93b'), 0.35)),
    radial('corona', x, y + 3, 21.8, haze('#ffef9b', 0.6))
  ]
  const reflection = [
    stroke(arms + stem, 'aura', power),
    stroke(arms + stem, 'shade', power * 0.82),
    stroke(arms + stem, 'bounce', power * 0.51),
    `<g opacity="${round(power)}" stroke="url(#edge)" stroke-width=".32" fill="url(#edge)">
      <path transform="translate(.11 -.10)" d="${leftEdge}"/>
      <path transform="translate(-.11 -.10)" d="${rightEdge}"/>
    </g>`
  ]
  return {
    defs: defs.join('\n'),
    glow: circle(x, y + 3, 22.9, 'url(#radiance)', power) + circle(x, y + 3, 21.8, 'url(#corona)', power),
    reflection: reflection.join('\n'),
    face: circle(x, y, 13.5, 'url(#sunlight)', sun)
  }
}

function day(hour: number, x: number, y: number) {
  const sunlight = halo(hour, x, y)
  const twilight = fade(hour, 17, 18) * (1 - fade(hour, 18, 19))
  const gold = blend('#ffbe32', '#ffdb3c', fade(hour, 6.8, 12) * (1 - fade(hour, 12, 16.5)))
  const sun = blend(gold, '#ffffff', fade(hour, 18.25, 20))
  const offset = hour < 12
    ? 4.66 * fade(hour, 5, 7.25)
    : (1 + 3.66 * (1 - fade(hour, 15, 18))) * (1 - fade(hour, 18, 20))
  const defs = [
    linear('amethyst', [15, 21, 84, 34], [[0, '#8454e8'], [0.32, '#7543d8'], [0.57, '#6735c5'], [0.84, '#592bae'], [1, '#502599']]),
    linear('shadow', [54, 63, 65, 87], [[0, '#502599', 0], [0.36, '#502599', 0.34], [0.75, '#32175f', 0.63], [1, '#32175f']]),
    `<linearGradient id="night" x1=".25" y1="0" x2=".68" y2="1">${stops([[0, indigo[0]], [0.5, indigo[1]], [1, indigo[2]]])}</linearGradient>`,
    `<clipPath id="eclipse"><circle cx="${x}" cy="${y}" r="13.5"/></clipPath>`,
    sunlight.defs
  ]
  const disc = offset === 0 ? circle(x, y, 13.5, 'url(#night)') : `${circle(x, y, 13.5, sun)}${sunlight.face}
    <circle cx="${round(x + 5 * offset)}" cy="${round(y - 3.5 * offset)}" r="13.5" fill="url(#night)" clip-path="url(#eclipse)"/>`
  // Paint the white backing last over the arms and reflections so the full 4.6-unit rim survives overlap.
  const layers = [
    sunlight.glow, outline, stroke(stem, 'amethyst'), stroke(arms, 'amethyst'), stroke(stem, 'shadow'),
    sunlight.reflection, circle(x, y, 18.1, 'white'), disc,
    twilight ? `<path id="north-star" transform="translate(${round(x - 4.2)} ${round(y + 2.8)}) scale(${round(0.675 * twilight)})" fill="white" d="${star}"/>` : ''
  ]
  return { defs, layers }
}

// The tips of the crescent stay on the chord where the disc and the cutout meet.
// The inner arc flattens and turns inwards as the indigo disc opens.
function crescent(open: number): string {
  const radius = 13.5
  const cut = 11
  const distance = 8.1
  const a = (radius ** 2 - cut ** 2 + distance ** 2) / (2 * distance)
  const b = Math.sqrt(radius ** 2 - a ** 2)
  const cos = 1 / Math.hypot(1, 0.7)
  const sin = -0.7 * cos
  const start = `${round(a * cos + b * sin)} ${round(a * sin - b * cos)}`
  const end = `${round(a * cos - b * sin)} ${round(a * sin + b * cos)}`
  const height = mix(radius - a, distance - cut - a, open)
  const inner = Math.abs(height) < 0.0001 ? 0 : round((b ** 2 + height ** 2) / (2 * Math.abs(height)))
  const arc = inner ? `A${inner} ${inner} 0 0 ${height < 0 ? 1 : 0} ` : 'L'
  return `M${start}A${radius} ${radius} 0 1 0 ${end}${arc}${start}Z`
}

// The face, bevel and white border share one path. A separate eclipse would split the crescent.
function moonFace(elapsed: number, path: string) {
  const colours = [
    indigo,
    ['#7698ff', '#424bda', '#231974'],
    ['#c8ceff', '#a29af4', '#6951cb'],
    ['#ffebc7', '#ffc49b', '#d07c80'],
    ['#ffc573', '#ffdb88', '#f28a50']
  ]
  const amber = fade(elapsed, 0.71, 1.32)
  const defs: string[] = []
  const layers: string[] = []
  if (amber < 1) {
    const i = Math.min(3, Math.floor(elapsed * 4))
    const t = fade(elapsed, i / 4, (i + 1) / 4)
    const [top, middle, bottom] = colours[i].map((c, k) => blend(c, colours[i + 1][k], t))
    defs.push(linear('moonlight', [-6.75, -13.5, 4.86, 13.5], [[0, top], [0.5, middle], [1, bottom]]))
    layers.push(`<path d="${path}" fill="url(#moonlight)"/>`)
  }
  if (amber > 0) {
    defs.push(radial('honey', -8.25, 2.5, 20.7, [
      [0, '#fff6b9'], [0.26, '#ffdf78'], [0.57, '#ffc14a'], [1, '#fa9325']
    ], 'gradientTransform="translate(-8.25 2.5) rotate(55) scale(1.05 .51) translate(8.25 -2.5)"'))
    defs.push(radial('contour', 0, 0, 13.5, [[0, '#f8841e', 0], [0.67, '#f8841e', 0], [0.89, '#f8841e', 0.16], [1, '#ed731b', 0.69]]))
    for (const fill of ['honey', 'contour']) layers.push(`<path d="${path}" fill="url(#${fill})" opacity="${round(amber)}"/>`)
  }
  return { defs, layers }
}

function night(hour: number, x: number, y: number) {
  const elapsed = hour > 21 ? hour - 21 : 5 - hour
  const open = fade(elapsed, 0, 1.32)
  const light = fade(elapsed, 0, 2.5)
  const path = crescent(open)
  const face = moonFace(elapsed, path)
  const violet = (from: string, to: string) => blend(from, to, light)
  const purple = violet('#502599', '#461e92')
  // Moonlight follows the moon, but the shadows on the letter move more slowly.
  const spill = (id: string, cx: number, cy: number, radius: number, colours: Stops, follow = 1) =>
    radial(id, cx + follow * (x - 50), cy + follow * (y - 19), radius, colours, '', light)
  const haze = (c: string, a: number): Stops => [[0, c, a], [0.44, c, a * 0.89], [0.69, c, a * 0.4], [0.84, c, a * 0.11], [1, c, 0]]
  const defs = [
    linear('violet', [14, 27, 83, 35], [
      [0, violet('#8454e8', '#8351e4')], [0.5, violet('#6d39cd', '#6937c9')], [1, violet('#502599', '#462198')]
    ]),
    linear('fall', [50, 56, 59, 90], [[0, purple, 0], [0.43, purple, 0.47], [1, violet('#32175f', '#2a1250')]]),
    spill('shadow', 67, 23, 25, [[0, '#2c1170', 0.64], [0.62, '#27085c', 0.31], [1, '#462289', 0]]),
    spill('cloud', 44, 24, 24, haze('#ffaa77', 0.2)),
    spill('vapor', 46, 24, 21, haze('#ffe08d', 0.32)),
    spill('south', 49, 42, 16, [[0, '#ffe3b0', 0.64], [0.23, '#ffe3b0', 0.38], [0.55, '#ffac75', 0.18], [1, '#ffac75', 0]], 0.4),
    spill('pool', 46, 23, 37, [
      [0, '#e8fcff'], [0.3, '#f6efff'], [0.4, '#f4ceff', 0.98], [0.55, '#cb81ff', 0.82], [0.84, '#9c5cff', 0.4], [1, '#6a37ce', 0]
    ]),
    spill('sun', 43, 24, 32, [
      [0.15, '#fffdeb'], [0.29, '#ffefbd'], [0.46, '#ffad6e', 0.87], [0.62, '#f984a0', 0.5], [0.79, '#e37fff', 0.28], [1, '#bb68ee', 0]
    ]),
    spill('shape', 75, 2, 47, [[0, '#210a55', 0.8], [0.8, '#200a52', 0.52], [0.97, '#150939', 0.44], [1, '#1b0743', 0]], 0.85),
    spill('reflected', 46, 25, 28, [[0, '#ffffff'], [0.39, '#fffffa'], [0.58, '#fee4ef', 0.84], [0.85, '#ffc385', 0.37], [1, '#ffb36d', 0]]),
    `<clipPath id="opening"><path clip-rule="evenodd" d="M0 0H100V100H0Z M${x} ${round(y - 16.5)}a16.5 16.5 0 1 0 0 33a16.5 16.5 0 1 0 0 -33Z"/></clipPath>`,
    ...face.defs
  ]
  const paint = (part: string) => [
    stroke(part, 'violet'), stroke(part, 'pool', 0.55), stroke(part, 'shadow', 0.43), stroke(part, 'sun', 0.91),
    stroke(part, 'shape', 0.46), stroke(part, 'south', 0.25), stroke(part, 'fall')
  ].join('\n')
  const layers = [
    circle(x - 6, y + 5, 24, 'url(#cloud)'), circle(x - 4, y + 5, 21, 'url(#vapor)'),
    outline,
    `<path transform="translate(${x} ${y})" d="${path}" stroke="white" fill="white" stroke-width="${mix(9.2, 7.4, open)}"/>`,
    paint(stem),
    `<g clip-path="url(#opening)">
${paint(arms)}
<path d="${leftEdge}" fill="url(#reflected)" opacity="0.95"/>
<path d="${rightEdge}" fill="url(#reflected)" opacity="0.58"/>
</g>`,
    `<g id="moon" transform="translate(${x} ${y})">${face.layers.join('\n')}</g>`
  ]
  return { defs, layers }
}

export function dayCycleSvg(hour: number): string {
  const t = ((hour % 24) + 24) % 24
  const angle = (t - 12) * Math.PI / 12
  const x = round(50 + 9 * Math.sin(angle))
  const y = round(24 - 5 * Math.cos(angle) ** 2)
  const { defs, layers } = t > 21 || t < 5 ? night(t, x, y) : day(t, x, y)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160" width="1024" height="1024">
<defs>
${defs.join('\n')}
</defs>
<g transform="translate(80 80) scale(1.536) translate(-50 -51)" stroke-linecap="round" stroke-linejoin="round">
${layers.join('\n')}
</g>
</svg>
`
}
