import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import type { ExtensionInfo, ID } from '../../../shared/types'
import { dispatch } from '../api'
import './extension-update.css'

/** What a row in a list of extensions shows of an update that waits: a line under the name, a button beside it, and what the new version wants, unfolded below. */
export function useUpdateReview(profileId: ID, { id, name, update }: ExtensionInfo) {
  // The same array as long as nothing in it changes (reconcileState): a version that wants something else is folded.
  const [unfoldedWants, setUnfoldedWants] = useState<string[]>()
  const row = useRef<HTMLDivElement>(null)
  const reviewButton = useRef<HTMLButtonElement>(null)
  const unfolded = useRef<HTMLDivElement>(null)
  const heading = useId()
  const isUnfolded = !!update && unfoldedWants === update.wants
  useEffect(() => {
    if (isUnfolded) unfolded.current?.focus()
  }, [isUnfolded])
  if (!update) return { row }

  const { wants } = update
  const foldTo = (nextFocus: HTMLElement | null) => {
    setUnfoldedWants(undefined)
    nextFocus?.focus()
  }
  const foldOnEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !isUnfolded) return
    event.stopPropagation()
    foldTo(reviewButton.current)
  }
  const answer = (allowed: boolean) => {
    dispatch({ type: 'answerExtensionUpdate', profileId, id, wants, allowed })
    foldTo(allowed ? row.current : reviewButton.current)
  }

  return {
    row,
    note: <small className="update-note">Update waiting</small>,
    review: (
      <button ref={reviewButton} className="btn" aria-label={`Review the update of ${name}`} aria-expanded={isUnfolded} onKeyDown={foldOnEscape} onClick={() => setUnfoldedWants(isUnfolded ? undefined : wants)}>
        Review
      </button>
    ),
    wishes: isUnfolded && (
      <div ref={unfolded} className="update-wishes" role="group" aria-labelledby={heading} tabIndex={-1} onKeyDown={foldOnEscape}>
        <p id={heading}>The new version also wants to:</p>
        <ul>
          {wants.map((wish) => (
            <li key={wish}>{wish}</li>
          ))}
        </ul>
        <div className="update-buttons">
          <button className="btn" onClick={() => answer(false)}>
            Not Now
          </button>
          <button className="btn primary" onClick={() => answer(true)}>
            Update
          </button>
        </div>
      </div>
    )
  }
}
