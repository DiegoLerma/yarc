export interface Scene<Picture> {
  id: string
  picture: Picture
  state?: 'instant' | 'loading' | 'leaving'
}

export function showScene<Picture>(scenes: Scene<Picture>[], id: string | undefined, picture: Picture, state?: 'loading'): Scene<Picture>[] {
  const position = scenes.findIndex((scene) => scene.id === id)
  if (id && position < 0) return [...scenes, { id, picture, state }]
  return scenes
    .filter((scene, index) => index <= position || scene.state !== 'loading')
    .map((scene, index) => {
      if (index > position) return { ...scene, state: 'leaving' }
      return index < position ? scene : { ...scene, picture, state: scene.state === 'leaving' ? undefined : scene.state }
    })
}

export function endFade<Picture>(scenes: Scene<Picture>[], ended: Scene<Picture>): Scene<Picture>[] {
  return ended.state === 'leaving' ? scenes.filter((scene) => scene !== ended) : scenes.slice(scenes.indexOf(ended))
}
