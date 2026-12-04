import { writeFileSync } from 'node:fs'

const LONG_TASK_MS = 50

export interface Tally {
  count: number
  total: number
  max: number
}

export interface PerfReport {
  /** Milliseconds since the process started. */
  marks: Record<string, number>
  tallies: Record<string, Tally>
}

export class Perf {
  private marks: Record<string, number> = {}
  private tallies: Record<string, Tally> = {}
  private readonly now: () => number

  constructor(now: () => number = () => performance.now()) {
    this.now = now
  }

  /** Only the first one counts: a second window showing isn't startup. */
  mark(name: string): void {
    this.marks[name] ??= Math.round(this.now())
  }

  add(name: string, value: number): void {
    const tally = (this.tallies[name] ??= { count: 0, total: 0, max: 0 })
    tally.count++
    tally.total += value
    tally.max = Math.max(tally.max, value)
  }

  /** Measured after the work that sent it, so a stopwatch around that work doesn't time the measuring. */
  addSize(name: string, sent: unknown): void {
    setImmediate(() => this.add(`${name} bytes`, Buffer.byteLength(JSON.stringify(sent))))
  }

  /** Call what it returns when the work is done. */
  stopwatch(name: string): () => void {
    const started = this.now()
    return () => this.add(`${name} ms`, this.now() - started)
  }

  watchStalls(every = 20): void {
    let due = this.now() + every
    setInterval(() => {
      const late = this.now() - due
      if (late > LONG_TASK_MS) this.add('main stalled ms', late)
      due = this.now() + every
    }, every).unref()
  }

  report(): PerfReport {
    return { marks: { ...this.marks }, tallies: structuredClone(this.tallies) }
  }

  /** Marks stay: startup happens once. */
  resetTallies(): void {
    this.tallies = {}
  }
}

/** Only with YARC_PERF=<file>: nothing is measured or kept without it, and the report never leaves this computer. */
export const perf = process.env.YARC_PERF ? new Perf() : undefined

const nothing = (): void => {}

export function stopwatch(name: string): () => void {
  return perf?.stopwatch(name) ?? nothing
}

export function timed<Result>(name: string, work: () => Result): Result {
  const done = stopwatch(name)
  try {
    return work()
  } finally {
    done()
  }
}

export function savePerfReport(): void {
  if (perf && process.env.YARC_PERF) writeFileSync(process.env.YARC_PERF, `${JSON.stringify(perf.report(), null, 2)}\n`)
}
