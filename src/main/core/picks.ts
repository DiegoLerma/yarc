import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { foldText } from '../../shared/text.ts'

export interface LearnedPick {
  target: string
  forSameText: boolean
}

const EARLIER_PICKS_FADE_TO = 0.7

const textKey = (typed: string): string => foldText(typed.trim()).replace(/\s+/g, ' ')

export class CommandBarPicks {
  private readonly db: DatabaseSync
  private readonly forgetStmt: StatementSync

  constructor(db: DatabaseSync) {
    this.db = db
    this.forgetStmt = this.db.prepare(
      `DELETE FROM picks WHERE target = ?1 OR (target LIKE 'tab:%' AND (typed, last) IN (SELECT typed, last FROM picks WHERE target = ?1))`
    )
  }

  matching(typed: string): LearnedPick[] {
    if (!this.db.isOpen) return []
    const rows = this.db
      .prepare(
        `SELECT target, MAX((typed = ?1) * uses) AS usesForSameText FROM picks
         WHERE typed = ?1 OR (instr(?1, ' ') = 0 AND substr(?1, 1, length(typed)) = typed) OR (length(?1) > 1 AND substr(typed, 1, length(?1)) = ?1)
         GROUP BY target ORDER BY usesForSameText DESC, SUM(uses) DESC, MAX(last) DESC, target LIKE 'tab:%' DESC`
      )
      .all(textKey(typed)) as { target: string; usesForSameText: number }[]
    return rows.map(({ target, usesForSameText }) => ({ target, forSameText: usesForSameText > 0 }))
  }

  learn(typed: string, targets: string[], now = Date.now()): void {
    const text = textKey(typed)
    this.db.prepare(`UPDATE picks SET uses = uses * ${EARLIER_PICKS_FADE_TO} WHERE typed = ?`).run(text)
    const pick = this.db.prepare('INSERT INTO picks VALUES (?, ?, 1, ?) ON CONFLICT DO UPDATE SET uses = uses + 1, last = excluded.last')
    for (const target of targets) pick.run(text, target, now)
  }

  forget(target: string): void {
    this.forgetStmt.run(target)
  }
}
