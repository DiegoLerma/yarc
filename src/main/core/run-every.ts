export function runEvery(steps: (() => void)[]): void {
  for (const step of steps) {
    try {
      step()
    } catch (err) {
      console.error('[closing] a step failed, going on with the next', err)
    }
  }
}
