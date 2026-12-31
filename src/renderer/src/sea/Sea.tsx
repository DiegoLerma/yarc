import { useEffect, useId, useMemo, useReducer, useRef, type CSSProperties, type ReactNode } from 'react'
import type { Rect, Space } from '../../../shared/types'
import { cx } from '../api'
import { lazyPanel } from '../lazy-panel'
import type { useSeaNow } from './useSeaNow'
import { BIG_DIPPER, HORIZON, LITTLE_DIPPER, NORTH_STAR, SEA_DRAWN_HEIGHT, STAR_STAGGER_SECONDS, STARS, WAVES, wavePath, wavePhase, type Disc, type FireworksPace, type SeaView } from '../../../shared/sea'
import { endFade, showScene, type Scene } from './scene-stack'
import { seaPalette } from './sea-palette'
import './sea.css'

const Fireworks = lazyPanel(() => import('./Fireworks'), (show) => show.Fireworks)
const Harbour = lazyPanel(() => import('./Harbour'), (scene) => scene.default)

export function SpaceLandscape({ space, sea, moving, home, sidebar }: { space: Space; sea: ReturnType<typeof useSeaNow>; moving: boolean; home?: Rect; sidebar: number }) {
  if (space.background === 'sea') return <Sea view={sea.view} fireworks={sea.fireworks} moving={moving} water={space.color} sky={space.color2} sidebar={sidebar} />
  if (space.background !== 'harbour') return null
  return <Harbour clock={sea.clock} localDay={sea.localDay} fireworks={sea.fireworks} moving={moving} home={home} sidebar={sidebar} />
}

export function SceneFade({ id, background, rect, children }: { id: string | undefined; background?: Space['background']; rect?: Rect; children: ReactNode }) {
  const scenes = useRef<Scene<ReactNode>[]>(id ? [{ id, picture: children, state: 'instant' }] : [])
  const [, redraw] = useReducer((drawn: number) => drawn + 1, 0)
  scenes.current = showScene(scenes.current, id, children, background && background !== 'sea' ? 'loading' : undefined)
  const shown = scenes.current.find((scene) => scene.id === id)
  const element = useRef<HTMLDivElement>(null)
  const showOnceLoaded = () => {
    const images = [...(element.current?.querySelectorAll('img') ?? [])]
    if (shown?.state !== 'loading' || !images.length || !images.every((image) => image.complete)) return
    shown.state = undefined
    redraw()
  }
  // The last image still loading can also be taken out of the picture, and then no load event comes.
  useEffect(showOnceLoaded)
  return (
    <div className={cx('scenes', rect && 'framed')} data-background={background} style={rect && { left: rect.x, top: rect.y, width: rect.width, height: rect.height }}>
      {scenes.current.map((scene) => (
        <div
          key={scene.id}
          ref={scene === shown ? element : undefined}
          className={cx('scene', scene.state)}
          onLoadCapture={showOnceLoaded}
          onTransitionEnd={() => {
            scenes.current = endFade(scenes.current, scene)
            redraw()
          }}
        >
          {scene.picture}
        </div>
      ))}
    </div>
  )
}

const percent = (value: number) => `${value}%`
const fadeDepth = [0.24, 0.41, 0.57, 1]

interface SeaProps {
  view: SeaView
  fireworks?: FireworksPace
  moving: boolean
  water?: string
  sky?: string
  sidebar?: number
}

export function Sea({ view, fireworks, moving, water, sky, sidebar = 0 }: SeaProps) {
  const id = useId()
  const phases = useMemo(() => WAVES.map((wave) => wavePhase(wave.periodSeconds)), [])
  const palette = useMemo(() => seaPalette(view, water, sky), [view, water, sky])
  const { light } = view
  const source = light && view[light.source]
  const { sky: colours, waves, strength } = palette
  const style = {
    background: `linear-gradient(${colours[0]}, ${colours[1]} ${percent(view.skyMid)}, ${colours[2]} 50%, ${colours[3]} 58%)`,
    '--star-opacity': view.stars,
    '--sun-fill': palette.disc,
    '--light': palette.light,
    '--power': strength,
    '--intensity': light?.intensity,
    '--sidebar': sidebar + 'px'
  } as CSSProperties
  return (
    <div className="sea" data-moving={moving || undefined} data-light={light?.source} style={style} aria-hidden="true">
      {STARS.map(([left, top], index) => (
        <span key={index} className="sea-star" style={{ left: percent(left), top: percent(top), animationDelay: `${(index % 5) * STAR_STAGGER_SECONDS}s` }} />
      ))}
      <div className="sea-sky">
        {view.constellations ? <Constellations /> : null}
        {view.moon ? <SeaDisc name="sea-moon" disc={view.moon} hidden={light?.source === 'sun'} /> : null}
        {view.sun ? <SeaDisc name="sea-sun" disc={view.sun} hidden={light?.source === 'moon'} /> : null}
        {fireworks && moving && <Fireworks pace={fireworks} horizon={HORIZON / 100} />}
      </div>
      {WAVES.map((wave, index) => {
        const gradient = `${id}-wave-${index}`
        return (
          <svg
            key={index}
            className="sea-wave"
            style={{ top: percent(wave.top), height: percent((wave.depth / SEA_DRAWN_HEIGHT) * 100), animationDuration: `${wave.periodSeconds}s`, animationDelay: phases[index] }}
            viewBox={`0 0 2560 ${wave.depth}`}
            preserveAspectRatio="none"
          >
            {water && (
              <defs>
                <linearGradient id={gradient} x2="0" y2="1">
                  <stop stopColor={waves[index]} />
                  <stop offset={fadeDepth[index]} stopColor={waves[index + 1]} />
                </linearGradient>
              </defs>
            )}
            <path
              d={wavePath(wave)}
              fill={water ? `url(#${gradient})` : waves[index]}
              stroke={water && palette.light}
              strokeOpacity={index === 0 ? 0.46 : 0.17}
            />
          </svg>
        )
      })}
      {fireworks && moving && <div className="sea-fireworks"><Fireworks pace={fireworks} horizon={HORIZON / 100} onWater /></div>}
      {source && (
        <div className="sea-reflection">
          <div className="sea-glow" style={{ left: percent(source.centerX) }}>
            <img src="./assets/sea/glints.svg" alt="" />
          </div>
        </div>
      )}
    </div>
  )
}

function SeaDisc({ name, disc, hidden }: { name: string; disc: Disc; hidden: boolean }) {
  return <span className={`sea-disc ${name}`} hidden={hidden} style={{ left: percent(disc.centerX), top: percent(disc.centerY), width: disc.size, height: disc.size }} />
}

const FOUR_POINTS = 'M12 0C12.6 8 16 11.4 24 12C16 12.6 12.6 16 12 24C11.4 16 8 12.6 0 12C8 11.4 11.4 8 12 0Z'

const fromNorthStar = ([x, y]: [number, number]) => ({
  left: `calc(${NORTH_STAR[0]}% + ${x} * var(--dipper-unit))`,
  top: `calc(${NORTH_STAR[1]}% + ${y} * var(--dipper-unit))`
})

function Constellations() {
  return (
    <>
      <span className="sea-north-star" style={{ left: percent(NORTH_STAR[0]), top: percent(NORTH_STAR[1]) }}>
        <svg viewBox="0 0 24 24">
          <path d={FOUR_POINTS} />
        </svg>
      </span>
      {BIG_DIPPER.map((star, index) => (
        <span key={`big-${index}`} className="sea-star big-dipper" style={fromNorthStar(star)} />
      ))}
      {LITTLE_DIPPER.map((star, index) => (
        <span key={`little-${index}`} className="sea-star little-dipper" style={fromNorthStar(star)} />
      ))}
    </>
  )
}
