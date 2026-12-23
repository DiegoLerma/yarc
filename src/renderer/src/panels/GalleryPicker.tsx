import { useRef } from 'react'
import { clockText } from '../../../shared/sun'
import { fitsPhotoBudget } from '../../../shared/photo-size'
import { COASTS, dailyCoast, type GalleryChoice } from '../../../shared/gallery'
import { coastImage } from '../sea/Gallery'
import { Icon } from '../icons'

export async function preparePhoto(file: File) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 25 * 1024 * 1024) throw new Error('unsupported')
  const header = await file.slice(0, 1024 * 1024).arrayBuffer()
  if (!fitsPhotoBudget(new DataView(header))) throw new Error('unsupported')
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, 3840 / Math.max(bitmap.width, bitmap.height))
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)))
  try {
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  } finally {
    bitmap.close()
  }
  const sample = new OffscreenCanvas(1, 1).getContext('2d')!
  sample.drawImage(canvas, 0, 0, 1, 1)
  const [red, green, blue] = sample.getImageData(0, 0, 1, 1).data
  const dark = red * 0.21 + green * 0.72 + blue * 0.07 < 125
  const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.92 })
  return { blob, dark }
}

interface GalleryProps {
  value: GalleryChoice
  day: number
  onChange: (value: GalleryChoice) => void
  onFile: (file: File) => void
  busy: boolean
  canPick: boolean
  error?: string
}

export function GalleryPicker({ value, day, onChange, onFile, busy, canPick, error }: GalleryProps) {
  const input = useRef<HTMLInputElement>(null)
  const daily = value === 'daily'
  const coast = dailyCoast(day)
  const today = daily ? COASTS.find(({ id }) => id === coast) : undefined
  const personal = typeof value === 'object'
  return (
    <div className="gallery-picker">
      <div className="gallery-coasts" role="group" aria-label="Choose a coast">
        {COASTS.map(({ id, name }) => (
          <button type="button" key={id} aria-pressed={value === id} aria-current={today?.id === id || undefined}
            onClick={() => onChange(id)} disabled={busy}>
            <span className="landscape-pick"><img alt="" src={coastImage(id, true)} /></span>
            <span className="landscape-pick-title">{name}</span>
          </button>
        ))}
      </div>
      <div className="gallery-options">
        <label>
          <input type="checkbox" role="switch" className="bend-switch" checked={daily} disabled={busy}
            onChange={() => onChange(daily ? coast : 'daily')} />
          Shuffle daily
        </label>
        {canPick && <>
          <input type="file" hidden ref={input} accept="image/jpeg,image/png,image/webp"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) onFile(file)
            }} />
          {personal && !error && <strong className="gallery-personal"><Icon name="check" size={14} /> My image</strong>}
          <button type="button" className="btn small" disabled={busy} onClick={() => input.current?.click()}>
            {personal ? 'Replace Image…' : <><Icon name="plus" size={14} /> Use My Image…</>}
          </button>
        </>}
      </div>
      {error ? <small role="alert">{error}</small> : (
        <small role="status">{busy ? 'Preparing image…' : today ? `${today.name} today. Changes at ${clockText(6)}. Pick a coast to keep it.` :
          personal ? 'A copy stays on this device only. Pick a coast to switch.' : 'Keep this coast or shuffle through all five each morning.'}</small>
      )}
    </div>
  )
}
