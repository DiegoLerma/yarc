import type { Space } from './types'

export type SeaTime = 'night' | 'dawn' | 'sunrise'

/** The Sea is drawn light, so a space on it is too. */
export function appearanceOf(space: Pick<Space, 'appearance' | 'background'>): Space['appearance'] {
  return space.background === 'sea' ? 'light' : space.appearance
}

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

export const DISCS: Record<SeaTime, Disc> = {
  night: { centerX: 81.4, centerY: 16, size: 64 },
  dawn: { centerX: 50, centerY: 61, size: 140 },
  sunrise: { centerX: 50, centerY: 55, size: 200 }
}

export const STARS: [left: number, top: number][] = [
  [6.6, 7.5], [16.6, 16.5], [25.8, 5.5], [36.6, 12.3], [47, 3.8], [57.3, 18.8], [67.2, 8.8],
  [89.8, 5], [94.8, 20], [10.9, 27.5], [71.9, 28.8], [85.2, 32.5], [29.7, 31.3], [54.7, 37.5]
]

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
