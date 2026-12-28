/** 724 is 12:04, 4204 is 1:10:04. */
export function timeText(seconds: number): string {
  const whole = Math.floor(seconds)
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor(whole / 60) % 60
  const twoDigits = (part: number) => String(part).padStart(2, '0')
  return `${hours ? `${hours}:${twoDigits(minutes)}` : minutes}:${twoDigits(whole % 60)}`
}
