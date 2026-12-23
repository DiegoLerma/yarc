import { useEffect, useRef, useState } from 'react'
import { galleryPicture, type GalleryChoice, type Coast } from '../../../shared/gallery'
import './gallery.css'

export const coastImage = (coast: Coast, small = false) => `./gallery/${coast}${small ? '-small' : ''}.webp`
const PHOTO_KEY = /^[0-9a-f-]{36}$/
const photoDirectory = async (create = false) => (await navigator.storage.getDirectory()).getDirectoryHandle('gallery', { create })

export async function savePhoto(photo: Blob): Promise<string> {
  const key = crypto.randomUUID()
  const directory = await photoDirectory(true)
  const file = await directory.getFileHandle(key, { create: true })
  try {
    const writer = await file.createWritable()
    await writer.write(photo)
    await writer.close()
    return key
  } catch (error) {
    await removePhoto(key)
    throw error
  }
}

export async function removePhoto(key: string) {
  if (!PHOTO_KEY.test(key)) return
  try {
    await (await photoDirectory()).removeEntry(key)
  } catch (error) {
    // All open windows see the same removal.
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
  }
}

export function usePhotoCleanup(keys?: string[]) {
  const previous = useRef<Set<string> | undefined>(undefined)
  useEffect(() => {
    if (!keys) return
    const keep = new Set(keys)
    if (previous.current) {
      for (const key of previous.current) {
        if (!keep.has(key)) void removePhoto(key).catch(() => console.warn('Could not remove a Gallery photo'))
      }
    } else if (keep.size) {
      // An empty profile may be recovering from a damaged state file.
      void prunePhotos(keep).catch(() => {})
    }
    previous.current = keep
  }, [keys])
}

async function prunePhotos(keep: Set<string>) {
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
  const [photo, setPhoto] = useState<{ key: string; src?: string }>()
  useEffect(() => {
    if (!local || local.startsWith('blob:')) return
    const missing = () => {
      setPhoto({ key: local })
      onMissing?.()
    }
    if (!PHOTO_KEY.test(local)) {
      missing()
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
    void read().catch(() => { if (!cancelled) missing() })
    return () => {
      cancelled = true
      if (src) URL.revokeObjectURL(src)
    }
  }, [local, onMissing])
  const preview = local?.startsWith('blob:') ? local : undefined
  if (local && !preview && photo?.key !== local) return <span className="gallery-image" aria-hidden="true" />
  const fallback = typeof picture === 'string' ? picture : picture.dark ? 'luz' : 'seto'
  const saved = photo?.key === local ? photo?.src : undefined
  const src = preview ?? saved ?? coastImage(fallback, small)
  const unreadable = () => {
    if (local) setPhoto({ key: local })
    onMissing?.()
  }
  return <img alt="" draggable={false} decoding="sync" className="gallery-image" src={src} onError={saved ? unreadable : undefined} />
}
