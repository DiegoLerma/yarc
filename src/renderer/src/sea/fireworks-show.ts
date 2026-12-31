import type { FireworksPace } from '../../../shared/sea'

export const TURN_SECONDS = 9
const CALM_TURNS = 7
const RISE_SECONDS = 1.3
const DRAG = 2.2

const HUES = ['--gold', '--sea-star', '--firework-rose', '--firework-coral', '--firework-mint', '--firework-azure', '--firework-violet'] as const
type Hue = (typeof HUES)[number]

const PALETTES: Hue[][] = [
  ['--gold', '--firework-coral', '--firework-rose', '--firework-violet'],
  ['--firework-azure', '--firework-mint', '--firework-violet', '--sea-star'],
  ['--firework-rose', '--gold', '--firework-azure', '--firework-violet'],
  ['--firework-mint', '--gold', '--firework-coral', '--sea-star'],
  ['--firework-coral', '--firework-azure', '--gold', '--firework-rose']
]

interface Shape {
  sparks: number
  /** Sparks fly together along this many branches; without it, each goes its own way. */
  branches?: number
  bursts: number
  gravity: number
  lift: number
  tail: number
  life: number
}

const SHAPES: Shape[] = [
  { sparks: 85, bursts: 1, gravity: 0.38, lift: 0.3, tail: 0.8, life: 3.6 },
  { sparks: 96, bursts: 3, gravity: 0.16, lift: 0.1, tail: 0.3, life: 2.2 },
  { sparks: 78, branches: 11, bursts: 1, gravity: 0.3, lift: 0.25, tail: 0.5, life: 3 },
  { sparks: 100, bursts: 1, gravity: 0.2, lift: 0.1, tail: 0.38, life: 2.6 }
]

interface Spark {
  hue: Hue
  tailHue: Hue
  from: Point
  speed: Point
  delay: number
  life: number
}

interface Point {
  x: number
  y: number
}

export interface Rocket extends Shape {
  /** Where it bursts, as a share of the scene. */
  at: Point
  lean: number
  start: number
  flying: Spark[]
}

function seeded(seed: number) {
  let state = Math.imul(seed + 1, 0x9e3779b1)
  return (from = 0, to = 1) => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return from + (to - from) * (((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32)
  }
}

/** The same turn gives the same rocket, in every window. */
export function rocketOf(turn: number): Rocket {
  const random = seeded(turn)
  const shape = SHAPES[turn % SHAPES.length]
  const palette = PALETTES[turn % PALETTES.length]
  const wobble = [random(0, 6.3), random(0, 6.3)]
  const width = random(0.8, 1.25)
  const branches = Array.from({ length: shape.branches ?? 0 }, (_unused, index) => ({ angle: ((index + random(0.1, 0.9)) / shape.branches!) * 2 * Math.PI, reach: random(0.6, 1.1) }))
  const bursts = Array.from({ length: shape.bursts }, (_unused, index) => ({
    from: index ? { x: random(0.35, 0.8) * (index % 2 ? 1 : -1), y: random(-0.35, 0.45) } : { x: 0, y: 0 },
    delay: index * 0.32,
    reach: shape.bursts > 1 ? random(0.5, 0.75) : 1
  }))
  const flying = Array.from({ length: shape.sparks }, (_unused, index): Spark => {
    const branch = branches[index % branches.length]
    const burst = bursts[index % bursts.length]
    const angle = branch ? branch.angle + random(-0.07, 0.07) : random(0, 2 * Math.PI)
    const uneven = 1 + 0.24 * Math.sin(2 * angle + wobble[0]) + 0.16 * Math.sin(3 * angle + wobble[1])
    const reach = burst.reach * (branch ? branch.reach * random(0.45, 1) : uneven * Math.sqrt(random(0.12, 1)))
    const hue = shape.bursts > 1 ? index % bursts.length : Math.floor(random() * palette.length)
    return {
      hue: palette[hue],
      tailHue: palette[(hue + 1) % palette.length],
      from: burst.from,
      speed: { x: reach * width * Math.cos(angle), y: reach * Math.sin(angle) - shape.lift },
      delay: burst.delay,
      life: shape.life * random(0.6, 1)
    }
  })
  const side = turn % 2 ? random(0.6, 0.86) : random(0.14, 0.42)
  return { ...shape, at: { x: side, y: random(0.15, 0.27) }, lean: random(-0.05, 0.05), start: random(0, 1.5), flying }
}

export const goesUp = (turn: number, pace: FireworksPace) => pace === 'festive' || turn % CALM_TURNS === 0

export const burstSecond = (rocket: Rocket) => rocket.start + RISE_SECONDS
export const lastSecond = (rocket: Rocket) => burstSecond(rocket) + (rocket.bursts - 1) * 0.32 + rocket.life

/** From the burst's middle, in lengths of its reach: flung out, slowed by the air and pulled down. */
export function sparkAt({ from, speed }: Spark, gravity: number, seconds: number): Point {
  const flown = 1 - Math.exp(-DRAG * seconds)
  return { x: from.x + speed.x * flown, y: from.y + speed.y * flown + gravity * (seconds - flown / DRAG) }
}

type Project = (point: Point, seconds: number) => Point
export interface Scene {
  width: number
  height: number
  horizon: number
  onWater: boolean
  color: (hue: Hue) => string
}

const MIRROR_DEPTH = 0.42

/** On the water a point lies mirrored under the horizon, pressed flat and pushed about by the waves. */
function projection({ height, horizon, onWater }: Scene): Project {
  if (!onWater) return (point) => point
  const shore = horizon * height
  return ({ x, y }, seconds) => {
    const depth = (shore - y) * MIRROR_DEPTH
    return { x: x + Math.sin(depth * 0.21 + seconds * 2.4) * (2 + depth * 0.045), y: shore + depth }
  }
}

function line(context: CanvasRenderingContext2D, scene: Scene, project: Project, from: Point, to: Point, seconds: number) {
  const start = project(from, seconds)
  const end = project(to, seconds)
  context.beginPath()
  if (scene.onWater) {
    const glint = 2.5 + (Math.abs(Math.round(end.x * 7 + end.y * 3)) % 7)
    context.moveTo(end.x - glint, end.y)
    context.lineTo(end.x + glint, end.y)
  } else {
    context.moveTo(start.x, start.y)
    context.lineTo(end.x, end.y)
  }
  context.stroke()
}

export function drawRocket(context: CanvasRenderingContext2D, rocket: Rocket, second: number, scene: Scene) {
  const project = projection(scene)
  const strength = scene.onWater ? 0.55 : 1
  const steps = scene.onWater ? 3 : 7
  const middle = { x: rocket.at.x * scene.width, y: rocket.at.y * scene.height }
  const reach = Math.min(scene.height * 0.2, scene.width * 0.16)
  const burning = second - burstSecond(rocket)
  if (scene.onWater) {
    context.beginPath()
    context.rect(0, scene.horizon * scene.height, scene.width, scene.height)
    context.clip()
  }
  context.globalCompositeOperation = 'lighter'
  context.lineCap = 'round'
  if (burning < 0) {
    const climbed = (progress: number) => {
      const left = (1 - Math.max(0, progress)) ** 2
      return { x: middle.x + rocket.lean * scene.width * left, y: middle.y + (scene.horizon * scene.height - middle.y) * left }
    }
    const progress = 1 + burning / RISE_SECONDS
    if (progress <= 0) return
    context.strokeStyle = scene.color('--gold')
    context.lineWidth = 1.6
    for (let step = 0; step < steps; step++) {
      context.globalAlpha = strength * 0.7 * (1 - step / steps) * Math.min(1, -burning * 5)
      line(context, scene, project, climbed(progress - (step + 1) * 0.02), climbed(progress - step * 0.02), second)
    }
    return
  }
  if (burning < 0.7) drawFlash(context, project(middle, second), reach, strength * (1 - burning / 0.7) ** 2, scene.color(rocket.flying[0].hue))
  for (const [index, spark] of rocket.flying.entries()) {
    const age = burning - spark.delay
    if (age <= 0 || age >= spark.life) continue
    const place = (seconds: number) => {
      const { x, y } = sparkAt(spark, rocket.gravity, Math.max(0, seconds))
      return { x: middle.x + x * reach, y: middle.y + y * reach }
    }
    const spent = age / spark.life
    const flicker = spent < 0.45 ? 1 : 0.65 + 0.35 * Math.sin(second * 26 + index * 1.7)
    const brightness = strength * flicker * (1 - spent ** 2.4)
    for (let step = 0; step < steps; step++) {
      const back = (rocket.tail * step) / steps
      context.globalAlpha = brightness * 0.9 * (1 - step / steps) ** 1.4
      context.strokeStyle = scene.color(step < steps / 2 ? spark.hue : spark.tailHue)
      context.lineWidth = 2 - step / steps
      line(context, scene, project, place(age - back - rocket.tail / steps), place(age - back), second)
    }
    if (scene.onWater) continue
    const tip = place(age)
    context.globalAlpha = brightness * (1 - spent * 0.6)
    context.strokeStyle = scene.color('--sea-star')
    context.lineWidth = 2
    line(context, scene, project, tip, tip, second)
  }
}

function drawFlash(context: CanvasRenderingContext2D, middle: Point, reach: number, strength: number, color: string) {
  const glow = context.createRadialGradient(middle.x, middle.y, 0, middle.x, middle.y, reach)
  glow.addColorStop(0, color)
  glow.addColorStop(1, 'transparent')
  context.globalAlpha = strength * 0.5
  context.fillStyle = glow
  context.fillRect(middle.x - reach, middle.y - reach, reach * 2, reach * 2)
}
