import { useEffect, useRef, type ComponentProps } from 'react'

export function Dialog(props: ComponentProps<'div'> & { 'aria-label': string }) {
  const dialog = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const keyboardIsInside = dialog.current?.contains(document.activeElement)
    if (!keyboardIsInside) dialog.current?.focus()
  }, [])
  return <div {...props} ref={dialog} role="dialog" tabIndex={-1} />
}
