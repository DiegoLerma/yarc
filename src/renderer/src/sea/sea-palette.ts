import type { SeaTime, SeaView } from '../../../shared/sea'

interface Palette {
  sky: [string, string, string, string]
  waves: [string, string, string, string, string]
  light: string
  disc: string
  strength: number
}

// Four sky stops and five water stops. Neighbouring waves share the colour at their edge.
const HOURS: Record<SeaTime, Palette> = {
  night: {
    sky: ['#0b1029', '#1b2b54', '#354d7a', '#59759a'],
    waves: ['#2b4a73', '#1c3457', '#132542', '#0b172e', '#080e22'],
    light: '#c4e8ff', disc: '#ffe1a4', strength: 0.29
  },
  dawn: {
    sky: ['#343d65', '#806a86', '#e79989', '#ffba93'],
    waves: ['#956f86', '#515078', '#303a5e', '#1c2a4b', '#101e3f'],
    light: '#ffc78e', disc: '#ffe3a9', strength: 0.42
  },
  sunrise: {
    sky: ['#94add5', '#e8cbd4', '#ffcd9b', '#ffe0ab'],
    waves: ['#bea1a4', '#6986a4', '#3e607f', '#1b395a', '#10243f'],
    light: '#ffc065', disc: '#ffe397', strength: 0.76
  },
  day: {
    sky: ['#75a9da', '#abd5ef', '#e2f1fa', '#f9f0df'],
    waves: ['#7bb6cf', '#4285ae', '#28608b', '#173e68', '#0d2b4c'],
    light: '#fff9c3', disc: '#fff3c2', strength: 0.36
  },
  sunset: {
    sky: ['#849fbe', '#e6a490', '#ff9b5c', '#ffcb80'],
    waves: ['#d58066', '#8e6976', '#445579', '#193553', '#10243f'],
    light: '#ffc065', disc: '#ffe397', strength: 0.76
  },
  dusk: {
    sky: ['#283656', '#765f82', '#e48c7c', '#ffb579'],
    waves: ['#905f75', '#514769', '#2b3559', '#172544', '#101e3f'],
    light: '#ffbb84', disc: '#ffe3a9', strength: 0.42
  }
}

export function seaPalette(view: SeaView, water?: string, sky?: string) {
  if (!view.light) {
    const token = (name: string) => `var(--sea-${view.from}-${name})`
    return {
      sky: [1, 2, 3, 4].map((stop) => token(`sky-${stop}`)),
      waves: [1, 2, 3, 4].map((stop) => token(`wave-${stop}`)),
      light: token('glow'), disc: token('disc'), strength: 0
    }
  }
  const from = HOURS[view.from]
  const to = HOURS[view.to]
  const mix = (first: string, second: string, amount = view.blend) =>
    first === second || amount === 0 ? first : `color-mix(in oklab, ${first}, ${second} ${amount * 100}%)`
  const colours = from.sky.map((stop, index) => mix(stop, to.sky[index]))
  if (sky) {
    const tint = Math.max(0, 1 - 1.25 * view.dark)
    colours[0] = mix(colours[0], sky, 0.45 * tint)
    colours[1] = mix(colours[1], sky, 0.2 * tint)
  }
  const waves = from.waves.map((stop, index) => {
    const base = mix(stop, to.waves[index])
    if (!water) return base
    const tint = [0.08, 0.22, 0.4, 0.28, 0.13][index] * (1 - view.dark)
    return mix(base, water, tint)
  })
  return {
    sky: colours, waves, light: mix(from.light, to.light), disc: mix(from.disc, to.disc),
    strength: from.strength + (to.strength - from.strength) * view.blend
  }
}
