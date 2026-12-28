import { skyPosition, type SunClock } from '../../../shared/sea.ts'

export const WIDTH = 1586
export const HEIGHT = 992
const BEHIND_THE_HILLS = 700
export const POLARIS = { x: WIDTH * 0.824, y: HEIGHT * 0.163 }
const clamp = (value: number) => Math.min(1, Math.max(0, value))
const mix = (from: number, to: number, amount: number) => from + (to - from) * amount

function fade(value: number, from: number, to: number) {
  const progress = clamp((value - from) / (to - from))
  return progress * progress * (3 - 2 * progress)
}

function smooth(value: number) {
  return fade(value, 0, 1)
}

type Plate = 'dawn' | 'day' | 'sunset' | 'night'

function light(from: Plate, to: Plate, progress: number) {
  const blend = smooth(progress)
  return blend === 1 ? [{ name: to, opacity: 1 }] : [{ name: from, opacity: 1 }, ...(blend ? [{ name: to, opacity: blend }] : [])]
}

function landscape(daylight: boolean, phase: number, sunset: number): { name: Plate; opacity: number }[] {
  if (sunset && daylight) return light('sunset', 'night', sunset * 0.55)
  if (!daylight && phase < 0.085) return light('sunset', 'night', 0.55 + 0.45 * phase / 0.085)
  if (!daylight) return light('night', 'dawn', (phase - 0.88) / 0.12)
  return phase < 0.5 ? light('dawn', 'day', (phase - 0.025) / 0.275) : light('day', 'sunset', (phase - 0.65) / 0.265)
}

function skyAt(position: ReturnType<typeof skyPosition>, lift: number, night: number) {
  const { sunIsUp, crossed } = position
  const hour = ((sunIsUp ? 6 : 18) + crossed * 12) % 24
  const daylight = fade(hour, 5, 7.25) * (1 - fade(hour, 15, 18))
  const lastLight = fade(hour, 15, 18) * (1 - fade(hour, 18, 20))
  const polaris = hour < 6 ? 1 - fade(hour, 5.55, 6) : fade(hour, 17, 18)
  const across = (1 - Math.cos(Math.PI * crossed) * (sunIsUp ? 1 : -1)) / 2
  const moonX = WIDTH * mix(0.15, 0.746, across)
  const moonY = 224 + (sunIsUp ? 96 : -103) * lift
  const lightX = sunIsUp ? WIDTH * mix(0.15, 0.854, across) : moonX
  const sinking = fade(hour, 15.5, 17.1)
  const lightY = sunIsUp ? mix(mix(mix(224, 649, across), 136, lift), BEHIND_THE_HILLS, sinking) : moonY

  const sunset = fade(hour, 17, 18)
  const dawn = hour < 6
  const moon = dawn ? 1 - fade(hour, 4.9, 5.55) : fade(hour, 17.14, 17.6)
  const solar = dawn ? fade(hour, 5.55, 6) : 1 - fade(hour, 17.24, 18)
  const sunDisc = fade(hour, 6, 6.35) * (1 - fade(hour, 16.75, 17.14))
  const moonlight = mix(0.14, 0.92, night)
  const brightness = mix(moonlight, Math.sqrt(daylight + 0.32 * lastLight), solar)
  return { moonX, moonY, lightX, lightY, sunset, solar, sunDisc, moon, brightness, polaris }
}

export function harbourAt(clock: SunClock, localDay: number) {
  const position = skyPosition(clock.hours, clock.day)
  const { sunIsUp, crossed } = position
  const nearHorizon = Math.min(crossed, 1 - crossed)
  const lift = Math.sin(crossed * Math.PI)
  const night = sunIsUp ? 0 : smooth(nearHorizon / 0.13)
  const sky = skyAt(position, lift, night)
  const plates = landscape(sunIsUp, crossed, sky.sunset)
  const horizon = 644
  const tide = Math.cos(2 * Math.PI * crossed) * 8
  const evening = sunIsUp && crossed > 0.5
  const birds = sunIsUp && nearHorizon < 0.25
  const departed = sunIsUp ? nearHorizon : 0
  const captain = sunIsUp && nearHorizon < 0.255 ? 'watch' : 'rest'

  const minute = Math.round(clock.hours * 60) % 1440
  const dusk = Math.round(clock.day.sunset * 60)
  const dawn = Math.round(clock.day.sunrise * 60)
  const neighbours = minute < 720 ? 1 - fade(minute, 40, 45) : fade(minute, dusk - 10, dusk)
  const lightsOut = Math.min(150, dawn)
  const home = minute < 720 ? 1 - fade(minute, lightsOut - 5, lightsOut) : neighbours
  const lantern = minute < 720 ? neighbours : fade(minute, dusk - 20, dusk + 5)
  return {
    plates, captain, sunIsUp, evening, horizon, lift, tide, birds, departed, localDay,
    nightArt: plates.findLast(plate => plate.opacity >= 0.5)?.name === 'night',
    neighbours, home, lantern,
    ...sky
  }
}

export type HarbourView = ReturnType<typeof harbourAt>

export const sunScale = (view: HarbourView) => 1 - 0.52 * view.lift

export function skyHeight(view: HarbourView, right: number, width: number) {
  if (!view.evening) return view.lightY
  const gap = right / Math.max(1, width)
  const radius = 84 * sunScale(view)
  const clearance = gap - (WIDTH - view.lightX + radius) / WIDTH
  const above = Math.min(HEIGHT * 0.33 - radius, view.lightY)
  return mix(above, view.lightY, smooth(clearance / 0.02))
}

const berths = [
  { left: 534, waterline: 880, scale: 0.92, facingLeft: false },
  { left: 693, waterline: 780, scale: 0.64, facingLeft: true },
  { left: 891, waterline: 848, scale: 0.72, facingLeft: true }
] as const

export function fleet(view: HarbourView) {
  const { localDay, departed, tide, horizon, evening } = view
  return berths.map((berth, index) => {
    const delay = (berths.length - 1 - index) * (0.016 + (localDay % 3) * 0.003)
    const stays = index === 0 && localDay % 5 === 0
    const voyage = stays ? 0 : clamp((departed - delay) / 0.255)
    const distance = 1 - (1 - voyage) ** 2.1
    const scale = mix(berth.scale, 0.05, distance)
    const left = mix(berth.left, 935 + 115 * index, distance)
    const waterline = mix(berth.waterline - tide, horizon + 4, 1 - (1 - distance) ** 1.42)
    const facingLeft = voyage ? evening : berth.facingLeft
    const wake = smooth(voyage * 9)
    const distanceScale = 1 - scale / berth.scale
    const foam = wake * clamp(distanceScale * 5) * fade(scale, 0.077, 0.19)
    const opacity = smooth((1 - voyage) * 7) * (1 - fade(distanceScale, 0.86, 0.97))
    return { index, left, waterline, scale, facingLeft, wake, foam, opacity }
  }).filter((boat) => boat.opacity > 0)
}

export type Boat = ReturnType<typeof fleet>[number]
