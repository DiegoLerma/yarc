import type { BendLook, BendWash } from './bends.ts'

type Rgb = [number, number, number]

export interface ColorMatrix {
  rows: [Rgb, Rgb, Rgb]
  offset: Rgb
}

const LUMA: Rgb = [0.2126, 0.7152, 0.0722]
const WHITE: Rgb = [1, 1, 1]
const BLACK: Rgb = [0, 0, 0]
const IDENTITY: ColorMatrix = { rows: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], offset: [0, 0, 0] }
// CSS hue-rotate(180deg): with an inversion it swaps light and dark and keeps each colour's hue.
const HALF_TURN: [Rgb, Rgb, Rgb] = [[-0.574, 1.43, 0.144], [0.426, 0.43, 0.144], [0.426, 1.43, -0.856]]
const SINGULAR = 1e-3
const CHANNELS = [0, 1, 2] as const

export function hexToRgb(hex: string): Rgb {
  const value = parseInt(hex.slice(1), 16)
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255]
}

const mix = (from: Rgb, to: Rgb, share: number): Rgb => [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share, from[2] + (to[2] - from[2]) * share]

function washMatrix(wash: BendWash): ColorMatrix {
  const amount = Math.min(1, Math.max(0, wash.amount))
  const main = hexToRgb(wash.main)
  const second = hexToRgb(wash.second)
  const light = wash.flip ? mix(main, BLACK, 0.82) : mix(main, WHITE, 0.86)
  const dark = wash.flip ? mix(second, WHITE, 0.8) : mix(second, BLACK, 0.78)
  const kept = wash.flip ? { rows: HALF_TURN.map((row) => row.map((cell) => -cell)) as [Rgb, Rgb, Rgb], offset: WHITE } : IDENTITY
  const rows = CHANNELS.map((channel) => CHANNELS.map((from) => (1 - amount) * kept.rows[channel][from] + amount * (light[channel] - dark[channel]) * LUMA[from])) as [Rgb, Rgb, Rgb]
  const offset = CHANNELS.map((channel) => (1 - amount) * kept.offset[channel] + amount * dark[channel]) as Rgb
  return { rows, offset }
}

export function lookMatrix(look: Pick<BendLook, 'wash' | 'brightness' | 'contrast'>): ColorMatrix | undefined {
  const brightness = look.brightness ?? 1
  const contrast = look.contrast ?? 1
  const washed = look.wash && look.wash.amount > 0 ? washMatrix(look.wash) : undefined
  if (!washed && brightness === 1 && contrast === 1) return undefined
  const base = washed ?? IDENTITY
  const scale = brightness * contrast
  return {
    rows: base.rows.map((row) => row.map((cell) => cell * scale)) as [Rgb, Rgb, Rgb],
    offset: base.offset.map((cell) => cell * scale + 0.5 - 0.5 * contrast) as Rgb
  }
}

export function inverseMatrix(matrix: ColorMatrix): ColorMatrix | undefined {
  const cofactor = (row: number, column: number): number => {
    const [top, bottom] = CHANNELS.filter((other) => other !== row)
    const [left, right] = CHANNELS.filter((other) => other !== column)
    const minor = matrix.rows[top][left] * matrix.rows[bottom][right] - matrix.rows[top][right] * matrix.rows[bottom][left]
    return (row + column) % 2 ? -minor : minor
  }
  const determinant = CHANNELS.reduce<number>((sum, column) => sum + matrix.rows[0][column] * cofactor(0, column), 0)
  if (Math.abs(determinant) < SINGULAR) return undefined
  const rows = CHANNELS.map((row) => CHANNELS.map((column) => cofactor(column, row) / determinant)) as [Rgb, Rgb, Rgb]
  const offset = rows.map((row) => -(row[0] * matrix.offset[0] + row[1] * matrix.offset[1] + row[2] * matrix.offset[2])) as Rgb
  return { rows, offset }
}

export function applyMatrix(matrix: ColorMatrix, color: Rgb): Rgb {
  return matrix.rows.map((row, channel) => row[0] * color[0] + row[1] * color[1] + row[2] * color[2] + matrix.offset[channel]) as Rgb
}

const cell = (value: number): string => String(Math.round(value * 10000) / 10000)

// As an SVG filter in a data: URL, so nothing is added to the page's own document.
export function filterUrl(matrix: ColorMatrix): string {
  const values = [...matrix.rows.map((row, channel) => [...row, 0, matrix.offset[channel]].map(cell).join(' ')), '0 0 0 1 0'].join(' ')
  const svg = `<svg xmlns='http://www.w3.org/2000/svg'><filter id='wash' color-interpolation-filters='sRGB'><feColorMatrix type='matrix' values='${values}'/></filter></svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}#wash")`
}
