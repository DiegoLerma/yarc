import { useSyncExternalStore } from 'react'

const onWindowResize = (resized: () => void) => {
  window.addEventListener('resize', resized)
  return () => window.removeEventListener('resize', resized)
}

/** Chromium tells the page its window's new size on its own time: main's state for that size can come first. */
export const useWindowSize = () => ({
  width: useSyncExternalStore(onWindowResize, () => window.innerWidth),
  height: useSyncExternalStore(onWindowResize, () => window.innerHeight)
})
