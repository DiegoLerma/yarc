import { useEffect, useRef } from 'react'
import type { FireworksPace } from '../../../shared/sea'
import { drawRocket, goesUp, lastSecond, rocketOf, TURN_SECONDS } from './fireworks-show'
import './fireworks.css'

const TURN_MS = TURN_SECONDS * 1000

export function Fireworks({ pace, horizon, onWater = false }: { pace: FireworksPace; horizon: number; onWater?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
    const tokens = getComputedStyle(canvas)
    const colors = new Map<string, string>()
    const color = (hue: string) => colors.get(hue) ?? colors.set(hue, tokens.getPropertyValue(hue)).get(hue)!
    let rocket = { turn: -1, ...rocketOf(0) }
    let frame = 0
    let wait: ReturnType<typeof setTimeout> | undefined
    const draw = () => {
      const now = Date.now()
      const turn = Math.floor(now / TURN_MS)
      const second = (now % TURN_MS) / 1000
      if (turn !== rocket.turn) rocket = { turn, ...rocketOf(turn) }
      const { clientWidth: width, clientHeight: height } = canvas
      // Setting its size also clears a canvas.
      canvas.width = width * devicePixelRatio
      canvas.height = height * devicePixelRatio
      const dark = reducedMotion.matches || !goesUp(turn, pace) || second > lastSecond(rocket)
      if (dark) {
        wait = setTimeout(draw, TURN_MS - (now % TURN_MS))
        return
      }
      context.scale(devicePixelRatio, devicePixelRatio)
      drawRocket(context, rocket, second, { width, height, horizon, onWater, color })
      frame = requestAnimationFrame(draw)
    }
    draw()
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(wait)
    }
  }, [pace, horizon, onWater])
  return <canvas ref={ref} className="fireworks" />
}
