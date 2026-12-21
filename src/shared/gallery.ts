export const COASTS = [
  { id: 'seto', name: 'Japan' },
  { id: 'nordland', name: 'Norway' },
  { id: 'amalfi', name: 'Italy' },
  { id: 'vik', name: 'Iceland' },
  { id: 'luz', name: 'Mexico' }
] as const

export type Coast = (typeof COASTS)[number]['id']
export type LocalPhoto = { local: string; dark: boolean }
export type GalleryChoice = Coast | 'daily' | LocalPhoto

export function sharedChoice(value: unknown): Coast | 'daily' | undefined {
  return value === 'daily' ? value : COASTS.find((coast) => coast.id === value)?.id
}

// Calendar days, including when the clocks change. Stay on yesterday's coast until 06:00.
export function galleryDay(now = new Date()): number {
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000 - (now.getHours() < 6 ? 1 : 0)
}

function shuffled(round: number): Coast[] {
  const order = COASTS.map((coast) => coast.id)
  let seed = Math.imul(round, 2654435761)
  for (let index = order.length - 1; index > 0; index--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const pick = Math.floor((seed / 2 ** 32) * (index + 1))
    const next = order[pick]
    order[pick] = order[index]
    order[index] = next
  }
  return order
}

export function dailyCoast(day: number): Coast {
  const count = COASTS.length
  const round = Math.floor(day / count)
  const order = shuffled(round)
  const last = count - 1
  // The next round's first picture must differ even when the app sleeps through the change.
  if (order[last] === shuffled(round + 1)[0]) {
    const previous = order[last - 1]
    order[last - 1] = order[last]
    order[last] = previous
  }
  return order[day - round * count]
}

export function galleryPicture(choice: GalleryChoice | undefined, day = galleryDay()): Coast | LocalPhoto {
  if (choice === 'daily') return dailyCoast(day)
  if (choice && typeof choice === 'object' && typeof choice.local === 'string') return choice
  return COASTS.find((coast) => coast.id === choice)?.id ?? COASTS[0].id
}

export function galleryIsDark(choice: GalleryChoice | undefined, day?: number): boolean {
  const picture = galleryPicture(choice, day)
  return typeof picture === 'string' ? picture === 'luz' : picture.dark
}
