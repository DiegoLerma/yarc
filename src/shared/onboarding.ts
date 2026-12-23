export type OnboardingScreen = 'hello' | 'import' | 'aboard'

export const ONBOARDING_SCREENS: OnboardingScreen[] = ['hello', 'import', 'aboard']

/** What one welcome import brought: counted from the sidebar before and after, so every importer counts the same way. */
export interface ImportSummary {
  spaces: number
  pinnedTabs: number
  bends: number
  history: boolean
  /** The browsers it came from, in the order they were listed. */
  browsers: string[]
  /** Arc was among them, so the screen lists what Arc keeps. */
  arc: boolean
  failedBrowsers: string[]
  browsersWithUnreadHistory: string[]
}

export function bringLabel(ticked: number): string {
  return ticked ? `Bring ${ticked} Aboard` : 'Continue'
}

export const ARC_CLOSES = Date.UTC(2026, 11, 22)

export function arcLine(now = Date.now()): string {
  return now < ARC_CLOSES
    ? 'Arc goes down on 22 December. Its files stay on disk, so importing still works after that.'
    : 'Arc has closed. Its files are still on this computer, so importing still works.'
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`

const listed = (parts: string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`)

export function importedLine(summary: ImportSummary | undefined): string {
  const cameOver = [
    ...(summary?.spaces ? [plural(summary.spaces, 'space')] : []),
    ...(summary?.pinnedTabs ? [plural(summary.pinnedTabs, 'pinned tab')] : []),
    ...(summary?.bends ? [plural(summary.bends, 'Bend')] : []),
    ...(summary?.history ? ['your history'] : [])
  ]
  if (!summary || !cameOver.length) return 'A fresh start. Your first space is ready.'
  return `${listed(cameOver)} came over from ${listed(summary.browsers)}.`
}

export function importProblemLines(summary: ImportSummary): string[] {
  return [
    ...summary.failedBrowsers.map((browser) => `${browser} couldn’t be imported. Quit ${browser}, then try again in Settings › Import & Export.`),
    ...summary.browsersWithUnreadHistory.map((browser) => `${browser}’s history couldn’t be read. Quit ${browser}, then import it again in Settings › Import & Export.`)
  ]
}
