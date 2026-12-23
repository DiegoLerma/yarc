import type { SeaTime, SeaView } from '../../../shared/sea'

const STRENGTH: Record<SeaTime, number> = {
  night: 0.29, dawn: 0.42, sunrise: 0.76, day: 0.36, sunset: 0.76, dusk: 0.42
}

export function seaPalette(view: SeaView, water?: string, sky?: string) {
  const { from, to, blend, dark } = view
  const mix = (first: string, second: string, amount: number) =>
    first === second || amount === 0 ? first : `color-mix(in oklab, ${first}, ${second} ${amount * 100}%)`
  const atHour = (name: string) => mix(`var(--sea-${from}-${name})`, `var(--sea-${to}-${name})`, blend)
  const colours = [1, 2, 3, 4].map((stop) => atHour(`sky-${stop}`))
  if (sky) {
    const shade = Math.min(1, 1.25 * dark)
    colours[0] = mix(mix(sky, 'var(--white)', 0.6), colours[0], shade)
    colours[1] = mix(mix(sky, 'var(--white)', 0.82), colours[1], shade)
  }

  const disc = atHour('disc')
  const light = view.light ? mix(disc, 'var(--sea-moon-light)', view.stars) : atHour('glow')
  const waves = water
    ? [
        mix(mix(water, 'var(--white)', 0.1), light, 0.25),
        water,
        mix(water, 'var(--black)', 0.2),
        mix(water, 'var(--black)', 0.39),
        mix(water, 'var(--black)', 0.56)
      ].map((stop) => mix(stop, 'var(--sea-deep)', dark * 0.82))
    : [1, 2, 3, 4].map((stop) => atHour(`wave-${stop}`))
  return {
    sky: colours, waves, light, disc,
    strength: STRENGTH[from] + (STRENGTH[to] - STRENGTH[from]) * blend
  }
}
