import { placeOfZone, type Place } from './zone-places.ts'

/** When the sun comes up and goes under, in hours on the computer's own clock. */
export interface SunDay {
  sunrise: number
  sunset: number
  /** The real times fell outside the hours the sea keeps, as where the sun stays up or away. */
  held?: boolean
}

export const FIXED_DAY: SunDay = { sunrise: 7, sunset: 19 }

const RADIANS = Math.PI / 180
const DAY_MS = 86_400_000
// Below the horizon by its own radius plus the air's bending: when the upper edge shows.
const SUN_EDGE_DEGREES = -0.833

const inDay = (hours: number) => ((hours % 24) + 24) % 24
const clamp = (value: number, least: number, most: number) => Math.min(most, Math.max(least, value))

/** Kept to hours that leave room for a dawn, a day and a dusk, also where the sun stays up or away. */
export function sunDay(date: Date, [latitude, longitude]: Place, minutesAheadOfUtc = -date.getTimezoneOffset()): SunDay {
  const dayOfYear = Math.round((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(date.getFullYear(), 0, 0)) / DAY_MS)
  const declination = -23.44 * Math.cos((2 * Math.PI * (dayOfYear + 10)) / 365) * RADIANS
  const season = (2 * Math.PI * (dayOfYear - 81)) / 364
  const sunAheadOfClockMinutes = 9.87 * Math.sin(2 * season) - 7.53 * Math.cos(season) - 1.5 * Math.sin(season)
  const cosineOfHalfDay = (Math.sin(SUN_EDGE_DEGREES * RADIANS) - Math.sin(latitude * RADIANS) * Math.sin(declination)) / (Math.cos(latitude * RADIANS) * Math.cos(declination))
  const halfDayHours = Math.acos(clamp(cosineOfHalfDay, -1, 1)) / RADIANS / 15
  const noon = inDay(12 - longitude / 15 - sunAheadOfClockMinutes / 60 + minutesAheadOfUtc / 60)
  const sunrise = clamp(noon - halfDayHours, 2, 9.5)
  const sunset = clamp(noon + halfDayHours, 14.5, 22)
  const held = sunrise !== noon - halfDayHours || sunset !== noon + halfDayHours
  return held ? { sunrise, sunset, held } : { sunrise, sunset }
}

export const zoneOfThisComputer = () => Intl.DateTimeFormat().resolvedOptions().timeZone

/** The real times for the time zone's main city when asked for and known, else the fixed day. */
export function dayOf(date: Date, followsSun: boolean, zone?: string): SunDay {
  const place = followsSun ? placeOfZone(zone ?? zoneOfThisComputer()) : undefined
  return place ? sunDay(date, place) : FIXED_DAY
}

export function clockText(hours: number): string {
  const minutes = Math.round(hours * 60)
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}
