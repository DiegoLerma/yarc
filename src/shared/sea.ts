import { galleryPicture } from './gallery.ts'
import { dayOf, type SunDay } from './sun.ts'
import type { Settings, Space } from './types'

export type SeaTime = 'night' | 'dawn' | 'sunrise' | 'day' | 'sunset' | 'dusk'

export const hasLandscape = (background: Space['background']) => background === 'sea' || background === 'harbour' || background === 'gallery'

// Only Colour exposes a per-space appearance. Keep its override for when the user switches back.
export function appearanceOf(space: Pick<Space, 'appearance' | 'background'>, theme: Settings['theme']): Space['appearance'] {
  if (space.appearance && !hasLandscape(space.background)) return space.appearance
  return theme === 'system' ? undefined : theme
}

function sceneShown(space: Pick<Space, 'background' | 'gallery'>, galleryDay?: number) {
  if (space.background !== 'gallery') return space.background
  const picture = galleryPicture(space.gallery, galleryDay)
  return typeof picture === 'string' ? picture : 'photo'
}

export function themeForSpace(space: Pick<Space, 'color' | 'color2' | 'appearance' | 'background' | 'gallery'>, theme: Settings['theme'], galleryDay?: number) {
  return { color: space.color, color2: space.color2, appearance: appearanceOf(space, theme), scene: sceneShown(space, galleryDay) }
}

export type SpaceTheme = ReturnType<typeof themeForSpace>

/** Positions are percentages of the sea's box, so it fills any window. */
export interface Wave {
  top: number
  depth: number
  periodSeconds: number
  crest: number
}

/** Drawn for an 800-high box: depth is the wave's height there, crest its swell. */
export const SEA_DRAWN_HEIGHT = 800

export const WAVES: Wave[] = [
  { top: 56.5, depth: 360, periodSeconds: 38, crest: 18 },
  { top: 62.5, depth: 320, periodSeconds: 26, crest: 24 },
  { top: 72, depth: 240, periodSeconds: 18, crest: 30 },
  { top: 83.5, depth: 140, periodSeconds: 12, crest: 30 }
]

export interface Disc {
  centerX: number
  centerY: number
  size: number
}

export type StillTime = 'night' | 'dawn' | 'sunrise'

const STILL_DISCS: Record<StillTime, Disc> = {
  night: { centerX: 81.4, centerY: 16, size: 64 },
  dawn: { centerX: 50, centerY: 61, size: 140 },
  sunrise: { centerX: 50, centerY: 55, size: 200 }
}

/** `skyMid`: where the sky's second colour sits, in percent. `dark`: how far a space's own colours sink into the night. */
const LOOKS: Record<SeaTime, { skyMid: number; stars: number; dark: number }> = {
  night: { skyMid: 40, stars: 1, dark: 0.72 },
  dawn: { skyMid: 32, stars: 0.35, dark: 0.5 },
  sunrise: { skyMid: 38, stars: 0, dark: 0 },
  day: { skyMid: 38, stars: 0, dark: 0 },
  sunset: { skyMid: 34, stars: 0, dark: 0.25 },
  dusk: { skyMid: 32, stars: 0.35, dark: 0.5 }
}

/** One moment of the sea: its colours are `from`'s mixed toward `to`'s by `blend`, 0 to 1. */
export type SeaView = {
  blend: number
  skyMid: number
  stars: number
  dark: number
  sun?: Disc
  moon?: Disc
  constellations: boolean
} & (
  | { from: StillTime; to: StillTime; light?: undefined }
  | { from: SeaTime; to: SeaTime; light: { source: 'sun' | 'moon'; intensity: number } }
)

/** Fixed views of Sea for illustrations. */
export function stillSea(time: StillTime): SeaView {
  const disc = STILL_DISCS[time]
  return { from: time, to: time, blend: 0, ...LOOKS[time], ...(time === 'night' ? { moon: disc } : { sun: disc }), constellations: false }
}

export const HORIZON = 59
const MOON_SIZE = 62
const SUN_SIZE = 130

export interface SunClock {
  hours: number
  day: SunDay
}

export function skyPosition(hours: number, { sunrise, sunset }: SunDay) {
  const sunIsUp = hours >= sunrise && hours < sunset
  const crossed = sunIsUp ? (hours - sunrise) / (sunset - sunrise) : ((hours - sunset + 24) % 24) / (24 - (sunset - sunrise))
  return { sunIsUp, crossed }
}

/** The sun crosses the sky from left to right while it is up; the moon does while the sun is under. */
export function seaAt(hours: number, day: SunDay): SeaView {
  const { sunrise, sunset } = day
  const turns: [hour: number, time: SeaTime][] = [
    [0, 'night'],
    [sunrise - 1.5, 'night'],
    [sunrise - 0.6, 'dawn'],
    [sunrise + 0.6, 'sunrise'],
    [sunrise + 2.5, 'day'],
    [sunset - 2.5, 'day'],
    [sunset - 0.4, 'sunset'],
    [sunset + 0.7, 'dusk'],
    [sunset + 1.6, 'night'],
    [24, 'night']
  ]
  const next = turns.findIndex(([hour]) => hour > hours)
  const [fromHour, from] = turns[next - 1]
  const [toHour, to] = turns[next]
  const linear = (hours - fromHour) / (toHour - fromHour)
  const blend = linear * linear * (3 - 2 * linear)
  const mixed = (key: keyof (typeof LOOKS)[SeaTime]) => LOOKS[from][key] + (LOOKS[to][key] - LOOKS[from][key]) * blend
  const { sunIsUp, crossed } = skyPosition(hours, day)
  const lift = Math.sin(Math.PI * crossed)
  const distance = Math.min(crossed, 1 - crossed)
  const rise = Math.min(1, distance * 6)
  const clearOfSearch = rise * rise * (3 - 2 * rise)
  const inTheSky = { centerX: 13 + 74 * crossed, centerY: HORIZON - (sunIsUp ? 28.5 : 26.5) * clearOfSearch - 13 * lift }
  const underTheSea = { centerX: 100 - inTheSky.centerX, centerY: HORIZON + lift * 30 }
  return {
    from,
    to,
    blend,
    skyMid: mixed('skyMid'),
    stars: mixed('stars'),
    dark: mixed('dark'),
    sun: { ...(sunIsUp ? inTheSky : underTheSea), size: SUN_SIZE - 46 * lift },
    moon: { ...(sunIsUp ? underTheSea : inTheSky), size: MOON_SIZE },
    constellations: true,
    light: { source: sunIsUp ? 'sun' : 'moon', intensity: Math.min(1, distance * 48) }
  }
}

const hoursOnTheClock = (date: Date) => date.getHours() + date.getMinutes() / 60

const HALF_A_DAY_MS = 43_200_000

export type FireworksPace = 'festive' | 'calm'

/** In the dark, from New Year's Eve to the last night of January, calmer after the first three nights. */
export function fireworksAt(now: Date, { hours, day }: SunClock): FireworksPace | undefined {
  const { sunIsUp, crossed } = skyPosition(hours, day)
  const evening = new Date(now.getTime() - HALF_A_DAY_MS)
  const newYearsEve = evening.getMonth() === 11 && evening.getDate() === 31
  const dark = !sunIsUp && Math.min(crossed, 1 - crossed) > 0.08
  if (!dark || !(newYearsEve || evening.getMonth() === 0)) return undefined
  return newYearsEve || evening.getDate() <= 2 ? 'festive' : 'calm'
}

/** `fixedHour` stands in for the clock, for a sea that looks the same on every run. */
export function seaNow(followsSun: boolean, fixedHour?: number, now = new Date()) {
  const day = dayOf(now, followsSun)
  const hours = fixedHour ?? hoursOnTheClock(now)
  const clock = { hours, day }
  return { view: seaAt(hours, day), clock, fireworks: fireworksAt(now, clock) }
}

/** Tests, previews and recordings draw the sea just after a fixed day's sunrise. */
export const STILL_HOUR = 7.6

export const INCOGNITO_HOUR = 23

export const STARS: [left: number, top: number][] = [
  [6.6, 7.5], [16.6, 16.5], [25.8, 5.5], [36.6, 12.3], [47, 3.8], [57.3, 18.8], [62.5, 5.5],
  [89.8, 5], [94.8, 20], [10.9, 27.5], [75.5, 34], [85.2, 32.5], [29.7, 31.3], [54.7, 37.5]
]

export const NORTH_STAR: [left: number, top: number] = [84, 13]

/** Pixels from the North Star, as the real sky has them: the Big Dipper's first two stars point at it, the Little Dipper's handle ends in it. */
export const BIG_DIPPER: [x: number, y: number][] = [[-108, 95], [-128, 116], [-165, 95], [-163, 71], [-185, 55], [-204, 41], [-239, 47]]
export const LITTLE_DIPPER: [x: number, y: number][] = [[-10, -15], [-30, -29], [-57, -32], [-81, -23], [-89, -38], [-61, -46]]

export const STAR_STAGGER_SECONDS = 0.7

/** One wave path for twice the box's width, so sliding it left by half loops without a seam. */
export function wavePath({ crest, depth }: Wave): string {
  const halfCrests = Array.from({ length: 7 }, (_unused, index) => `T${(index + 2) * 320} ${crest}`).join(' ')
  return `M0 ${crest} Q160 0 320 ${crest} ${halfCrests} V${depth} H0 Z`
}

/** A negative animation-delay that puts every sea at the same point of the loop, whenever it was drawn. */
export function wavePhase(periodSeconds: number, now = Date.now()): string {
  const periodMs = periodSeconds * 1000
  return `${-(now % periodMs) / 1000}s`
}
