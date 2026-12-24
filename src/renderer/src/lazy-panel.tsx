import { useEffect, useState, type ComponentType } from 'react'

// React's lazy() needs a Suspense, and what follows its fallback, even an empty one, waits 300 ms.
export function lazyPanel<Module, Props extends object>(load: () => Promise<Module>, pick: (panelModule: Module) => ComponentType<Props>) {
  let loaded: ComponentType<Props> | undefined
  return function LazyPanel(props: Props) {
    const [Panel, setPanel] = useState(() => loaded)
    useEffect(() => {
      if (Panel) return
      const failWhileDrawing = (error: unknown) =>
        setPanel(() => {
          throw error
        })
      load().then((panelModule) => setPanel(() => (loaded = pick(panelModule))), failWhileDrawing)
    }, [])
    return Panel && <Panel {...props} />
  }
}
