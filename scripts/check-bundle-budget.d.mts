export interface SurfaceLimits {
  entryJs?: number
  js?: number
  css?: number
  total?: number
}

export interface BundleBudgetConfig {
  surfaces?: Record<string, SurfaceLimits>
  files?: Record<string, number>
}

export interface ReferencedAssets {
  entryScripts: string[]
  js: string[]
  css: string[]
}

export interface SurfaceMeasurement {
  htmlFile: string
  entryJsBytes: number
  jsBytes: number
  cssBytes: number
  totalBytes: number
  files: Record<string, number>
  limits: SurfaceLimits
}

export interface FileMeasurement {
  filePath: string
  bytes: number
  limit: number
}

export interface BundleBudgetReport {
  ok: boolean
  surfaces: SurfaceMeasurement[]
  files: FileMeasurement[]
  failures: string[]
}

export const DEFAULT_BUDGETS: BundleBudgetConfig
export function referencedAssets(html: string): ReferencedAssets
export function measureSurface(rendererDir: string, htmlFile: string): Omit<SurfaceMeasurement, 'limits'>
export function checkBundleBudgets(outDir: string, budgets?: BundleBudgetConfig): BundleBudgetReport
