import { useEffect, useMemo, useState } from 'react'
import { seaNow, type SeaView } from '../../../shared/sea'

const MINUTE_MS = 60_000

/** The sea of this minute, and whether text on it has to be light. Every sea on screen turns on the minute, so two never differ. */
export function useSeaNow(followsSun: boolean, fixedHour?: number): { view: SeaView; dark: boolean } {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    let nextMinute: ReturnType<typeof setTimeout>
    const waitForNextMinute = () => {
      nextMinute = setTimeout(() => {
        setNow(new Date())
        waitForNextMinute()
      }, MINUTE_MS - (Date.now() % MINUTE_MS))
    }
    waitForNextMinute()
    return () => clearTimeout(nextMinute)
  }, [])
  return useMemo(() => seaNow(followsSun, fixedHour, now), [followsSun, fixedHour, now])
}
