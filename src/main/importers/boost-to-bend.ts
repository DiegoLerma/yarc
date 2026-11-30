import { ANY_HOST, cleanSite, fontWithFallbacks, lineCount, validBend, type Bend, type BendLook, type BendWash } from '../../shared/bends.ts'
import { hsvToHex } from '../../shared/colors.ts'
import type { ArcBoost } from './arc-boosts.ts'
import { isObj, num, str, type Obj } from './loose-json.ts'

const DEFAULT_SECOND_HUE_OFFSET = 45
// Arc's own formula from wheel to colours isn't known; this strength comes close on the Boosts it was compared with.
const WASH_AMOUNT = 0.6

const dataOf = (boost: ArcBoost): Obj => (isObj(boost.data) ? boost.data : {})

// A hue at full strength is HSL lightness one half, which in HSV is this saturation and value.
function wheelColor(hueDegrees: number, saturation: number): string {
  const strength = Math.min(1, Math.max(0, saturation))
  return hsvToHex({ h: ((hueDegrees % 360) + 360) % 360, s: (2 * strength) / (1 + strength), v: (1 + strength) / 2 })
}

function wheelOf(data: Obj): Obj | undefined {
  const driven = isObj(data.colorScheme) ? data.colorScheme.colorWheelDriven : undefined
  return isObj(driven) && isObj(driven._0) ? driven._0 : undefined
}

function washOf(data: Obj): BendWash | undefined {
  const wheel = wheelOf(data)
  const placeholder = { main: '#7c6cf2', second: '#e0607e', amount: WASH_AMOUNT, flip: false, sparePhotos: true }
  if (!wheel) return isObj(data.colorScheme) && 'themeDriven' in data.colorScheme ? { ...placeholder, follow: true } : undefined
  const hue = num(wheel.primaryHueDegrees) ?? 0
  const saturation = num(wheel.primarySaturation) ?? 0.5
  return {
    main: wheelColor(hue, saturation),
    second: wheelColor(hue + (num(wheel.secondaryHueOffset) ?? DEFAULT_SECOND_HUE_OFFSET), saturation),
    amount: WASH_AMOUNT,
    flip: wheel.invertLightness === true,
    sparePhotos: true
  }
}

function lookOf(data: Obj): BendLook {
  const wheel = wheelOf(data)
  const base = wheel && isObj(wheel.baseAppearance) ? wheel.baseAppearance : {}
  const family = isObj(data.font) ? str(data.font.family) : undefined
  return {
    appearance: 'dark' in base ? 'dark' : 'light' in base ? 'light' : undefined,
    wash: washOf(data),
    font: family ? fontWithFallbacks(family) : undefined,
    zoom: isObj(data.textZoom) ? num(data.textZoom.level) : undefined,
    case: str(data.textTransform) as BendLook['case']
  }
}

const selectorsOf = (data: Obj): string[] => (Array.isArray(data.zaps) ? data.zaps.filter((zap) => typeof zap === 'string') : [])

export function boostToBend(boost: ArcBoost, id: string, order: number, kept?: Bend): Bend | undefined {
  const data = dataOf(boost)
  const site = cleanSite(boost.hostPattern)
  const code = typeof data.js === 'string' ? data.js : ''
  return validBend({
    bend: 1,
    id,
    name: boost.title || site,
    by: boost.author,
    on: kept?.on ?? boost.isActive,
    sites: [site],
    when: kept?.when,
    look: lookOf(data),
    zaps: selectorsOf(data).map((selector) => ({ selector, mode: 'hide' })),
    css: typeof data.css === 'string' ? data.css : '',
    script: code.trim() ? { code, runAt: 'ready', on: true } : undefined,
    from: { arc: boost.id, wheel: wheelOf(data) },
    network: kept?.network ?? [ANY_HOST],
    order: kept?.order ?? order
  })
}

const some = (amount: number, one: string): string => `${amount} ${one}${amount === 1 ? '' : 's'}`

export function boostParts(boost: ArcBoost): string {
  const data = dataOf(boost)
  const look = lookOf(data)
  const zaps = selectorsOf(data).length
  const styles = lineCount(typeof data.css === 'string' ? data.css : '')
  const script = lineCount(typeof data.js === 'string' ? data.js : '')
  const parts = [
    (look.wash || look.appearance) && 'colours',
    look.font && 'font',
    look.case && look.case !== 'none' && look.case,
    look.zoom && look.zoom !== 100 && `text at ${look.zoom}%`,
    zaps > 0 && some(zaps, 'zap'),
    styles > 0 && `${some(styles, 'line')} of styles`,
    script > 0 && `a ${script}-line script`
  ].filter((part): part is string => !!part)
  const joined = parts.join(', ')
  return joined.charAt(0).toUpperCase() + joined.slice(1)
}
