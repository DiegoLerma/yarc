type SkyAndHorizon = readonly [sky: string, horizon: string]

/** `--scene-sky` and `--scene-horizon` of tokens.css, for what YARC draws where that file doesn't reach (test/unit/scene-colors.test.ts keeps them the same). */
export const SCENES: Record<'day' | 'night', Record<string, SkyAndHorizon>> = {
  day: {
    sea: ['color-mix(in oklab, var(--space) 45%, #9fbcf9)', '#f9cdb8'],
    harbour: ['#6aa9d8', '#f8c795'],
    seto: ['#9999c8', '#f0aca6'],
    nordland: ['#7cc4dc', '#7fbfb4'],
    amalfi: ['#6f9cc6', '#e0976c'],
    vik: ['#8f9cab', '#a3a0a8'],
    luz: ['#547fb5', '#2f7f8f']
  },
  night: {
    sea: ['color-mix(in oklab, var(--space) 40%, #19164c)', 'color-mix(in oklab, var(--space) 60%, #262c96)'],
    harbour: ['#2447a0', '#4f78b8'],
    nordland: ['#498aa7', '#7fbfb4'],
    luz: ['#1f4f8c', '#2f7f8f']
  }
}

export function skyAndHorizon({ color, color2, scene = '' }: { color: string; color2?: string; scene?: string }, dark: boolean): SkyAndHorizon {
  return (dark && SCENES.night[scene]) || SCENES.day[scene] || [color, color2 || color]
}
