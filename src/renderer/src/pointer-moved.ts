import { useEffect, useRef } from 'react'

// Chromium also sends a move for a pointer that lies still where a panel opens.
export function usePointerMoved(): () => boolean {
  const pointer = useRef({ position: '', moved: false })
  useEffect(() => {
    const follow = ({ clientX, clientY }: MouseEvent) => {
      const { position: before } = pointer.current
      const position = `${clientX},${clientY}`
      pointer.current = { position, moved: before !== '' && before !== position }
    }
    window.addEventListener('mousemove', follow, true)
    return () => window.removeEventListener('mousemove', follow, true)
  }, [])
  return () => pointer.current.moved
}
