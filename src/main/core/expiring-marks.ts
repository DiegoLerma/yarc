export class ExpiringMarks {
  private marks = new Map<number, number>()
  private readonly ttlMs: number

  constructor(ttlMs: number) {
    this.ttlMs = ttlMs
  }

  mark(id: number, now = Date.now()): void {
    this.marks.set(id, now)
  }

  renew(id: number, now = Date.now()): void {
    if (this.marks.has(id)) this.marks.set(id, now)
  }

  has(id: number, now = Date.now()): boolean {
    const markedAt = this.marks.get(id)
    return markedAt !== undefined && now - markedAt < this.ttlMs
  }

  forget(id: number): void {
    this.marks.delete(id)
  }
}
