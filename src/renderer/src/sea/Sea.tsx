import { useMemo } from 'react'
import { DISCS, SEA_DRAWN_HEIGHT, STAR_STAGGER_SECONDS, STARS, WAVES, wavePath, wavePhase, type SeaTime } from '../../../shared/sea'
import './sea.css'

const percent = (value: number) => `${value}%`

export function Sea({ time, moving }: { time: SeaTime; moving: boolean }) {
  const phases = useMemo(() => WAVES.map((wave) => wavePhase(wave.periodSeconds)), [])
  const disc = DISCS[time]
  return (
    <div className="sea" data-time={time} data-moving={moving || undefined} aria-hidden="true">
      {STARS.map(([left, top], index) => (
        <span key={index} className="sea-star" style={{ left: percent(left), top: percent(top), animationDelay: `${(index % 5) * STAR_STAGGER_SECONDS}s` }} />
      ))}
      <span className="sea-disc" style={{ left: percent(disc.centerX), top: percent(disc.centerY), width: disc.size, height: disc.size }} />
      {WAVES.map((wave, index) => (
        <svg
          key={index}
          className="sea-wave"
          style={{ top: percent(wave.top), height: percent((wave.depth / SEA_DRAWN_HEIGHT) * 100), animationDuration: `${wave.periodSeconds}s`, animationDelay: phases[index] }}
          viewBox={`0 0 2560 ${wave.depth}`}
          preserveAspectRatio="none"
        >
          <path d={wavePath(wave)} />
        </svg>
      ))}
    </div>
  )
}
