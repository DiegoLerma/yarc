/** `offered`: the page is an article; `open`: YARC shows only that. */
export type Reader = 'offered' | 'open'

export interface ReaderLook {
  size: number
  sans: boolean
}

export const TEXT_SIZE = { usual: 19, smallest: 16, largest: 24 }

/** The light of the space the article is read in, as CSS colours; the first may be named in the other two as `var(--space)`. */
export interface ReaderLight {
  space: string
  sky: string
  horizon: string
  dark: boolean
}
