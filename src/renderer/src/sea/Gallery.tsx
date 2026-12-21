import { useEffect, useState } from 'react'
import { galleryPicture, type GalleryChoice, type Coast } from '../../../shared/gallery'
import type { Space } from '../../../shared/types'
import './gallery.css'

export const coastImage = (coast: Coast, small = false) => `./gallery/${coast}${small ? '-small' : ''}.webp`
const PHOTO_KEY = /^[0-9a-f-]{36}$/
const photoDirectory = async (create = false) => (await navigator.storage.getDirectory()).getDirectoryHandle('gallery', { create })

export async function savePhoto(photo: Blob): Promise<string> {
  const key = crypto.randomUUID()
  const directory = await photoDirectory(true)
  const file = await directory.getFileHandle(key, { create: true })
  const writer = await file.createWritable()
  await writer.write(photo)
  await writer.close()
  return key
}

// Another window may be between finishing the file and saving the Space.
export async function prunePhotos(spaces: Space[]) {
  const keep = new Set(spaces.flatMap(({ gallery }) => gallery && typeof gallery === 'object' ? [gallery.local] : []))
  // An empty set can mean the profile opened in recovery. Its backup may still refer to those files.
  if (keep.size === 0) return
  const directory = await photoDirectory()
  for await (const [key, handle] of directory) {
    if (handle.kind !== 'file' || !PHOTO_KEY.test(key) || keep.has(key)) continue
    const file = await handle.getFile()
    if (Date.now() - file.lastModified > 86_400_000) await directory.removeEntry(key)
  }
}

export function GalleryImage({ choice, day, small, onMissing }: { choice: GalleryChoice | undefined; day: number; small?: boolean; onMissing?: () => void }) {
  const picture = galleryPicture(choice, day)
  const local = typeof picture === 'object' ? picture.local : undefined
  const [photo, setPhoto] = useState<{ key: string; src: string }>()
  useEffect(() => {
    if (!local || local.startsWith('blob:')) return
    if (!PHOTO_KEY.test(local)) {
      onMissing?.()
      return
    }
    let cancelled = false
    let src: string | undefined
    const read = async () => {
      const directory = await photoDirectory()
      const file = await (await directory.getFileHandle(local)).getFile()
      if (cancelled) return
      src = URL.createObjectURL(file)
      setPhoto({ key: local, src })
    }
    void read().catch(() => { if (!cancelled) onMissing?.() })
    return () => {
      cancelled = true
      if (src) URL.revokeObjectURL(src)
    }
  }, [local, onMissing])
  const preview = local?.startsWith('blob:') ? local : undefined
  const fallback = typeof picture === 'string' ? picture : picture.dark ? 'luz' : 'seto'
  const saved = photo?.key === local ? photo?.src : undefined
  const src = preview ?? saved ?? coastImage(fallback, small)
  const unreadable = () => {
    setPhoto(undefined)
    onMissing?.()
  }
  return <img alt="" draggable={false} className="gallery-image" src={src} onError={saved ? unreadable : undefined} />
}
