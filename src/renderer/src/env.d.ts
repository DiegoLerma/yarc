declare module '*.css'
declare module '*.svg' {
  const url: string
  export default url
}
/** In Chromium since 140, not yet in TypeScript's own types. */
interface ScrollIntoViewOptions {
  container?: 'all' | 'nearest'
}
