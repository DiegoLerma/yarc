const LONGEST = 60

/** Without the characters Windows keeps out of file names, and short enough for every disk. */
export function fileNameFrom(title: string): string {
  const allowed = title.replace(/[\\/:*?"<>|\p{Cc}]/gu, '-')
  return [...allowed].slice(0, LONGEST).join('').trim() || 'Page'
}
