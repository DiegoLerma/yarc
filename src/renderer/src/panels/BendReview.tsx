import { useState } from 'react'
import type { SpaceChoice } from '../../../shared/bend-views'
import { EVERY_SITE, lineCount } from '../../../shared/bends'
import type { AppState } from '../../../shared/types'
import { activeSpace, dispatch } from '../api'
import { Icon } from '../icons'
import { ScriptScan, SpaceChoiceRow } from './bend-controls'
import { Dialog } from './Dialog'
import './panels.css'
import './bends.css'

type Shown = 'zaps' | 'styles' | 'script'

const DAY = 86_400_000

function lastOpened(site: string, time: number | undefined): string {
  if (!time) return `You haven’t opened ${site} in this space’s profile.`
  const days = Math.floor((Date.now() - time) / DAY)
  return `You last opened ${site} ${days < 1 ? 'today' : days < 2 ? 'yesterday' : `${days} days ago`}.`
}

export function BendReview({ state }: { state: AppState }) {
  const review = state.bends?.review
  const [spaces, setSpaces] = useState<SpaceChoice>('this')
  const [shown, setShown] = useState<Shown>()
  if (!review) return null
  const answer = (add: boolean) => {
    setShown(undefined)
    dispatch({ type: 'bend', op: 'answerReview', id: review.id, add, spaces })
  }
  const toggle = (part: Shown) => () => setShown(shown === part ? undefined : part)
  const scriptLines = lineCount(review.script)
  return (
    <Dialog className="panel sheet bend-sheet narrow" aria-label="Add this Bend?">
      <header>
        <span className="spacer">Add this Bend?</span>
        <button className="icon-btn" title="Cancel" onClick={() => answer(false)}>
          <Icon name="x" />
        </button>
      </header>
      <div className="body bend-sheet-body">
        <div className="bend-review-head">
          <span className="bend-letter big">{(review.name.replace(/^[^a-z0-9]+/i, '')[0] ?? '•').toUpperCase()}</span>
          <div>
            <strong>{review.name}</strong>
            <span className="bend-sub">From the file {review.file}</span>
          </div>
        </div>
        <p className="note">
          {review.by ? `It says it was made by “${review.by}”. YARC can’t check who that is. ` : 'It doesn’t say who made it. '}
          {review.sites.length === 1 && review.sites[0] !== EVERY_SITE && lastOpened(review.sites[0], review.lastVisit)}
        </p>
        <div className="bend-review-sites">
          <span className="bend-sub">It changes {review.sites.length === 1 ? 'this site' : `these ${review.sites.length} sites`}, and nothing else:</span>
          <ul>
            {review.sites.map((site) => (
              <li key={site}>
                <code>{site === EVERY_SITE ? 'Every site you visit' : site}</code>
                {site !== EVERY_SITE && <span className="bend-sub">{site.includes('/') ? 'the pages under this address' : 'and every address under it'}</span>}
              </li>
            ))}
          </ul>
        </div>
        <div className="bend-list">
          {review.does.map((line) => {
            const part: Shown | undefined = line.startsWith('Adds') ? 'styles' : line.startsWith('Hides') ? 'zaps' : undefined
            return (
              <div key={line} className="bend-does">
                <span className="bend-does-mark">
                  <Icon name="check" />
                </span>
                <span className="spacer">{line}</span>
                {part && (
                  <button className="btn small" onClick={toggle(part)}>
                    {part === 'zaps' ? 'Show Them' : 'Read'}
                  </button>
                )}
              </div>
            )
          })}
          <div className="bend-does">
            <span className="bend-does-mark safe">
              <Icon name="shieldCheck" />
            </span>
            <span className="spacer bend-does-text">
              <span>Loads nothing from the network</span>
              <span className="bend-sub">
                {review.blockedHosts.length
                  ? `Its styles wanted to load from ${review.blockedHosts.join(', ')}. That is taken out, so they can’t report what you see; you can allow a host later in its Code tab.`
                  : 'Its styles can’t fetch images or fonts from other sites, so they can’t report what you see.'}
              </span>
            </span>
          </div>
        </div>
        {shown === 'zaps' && <pre className="bend-read">{review.zaps.map((zap) => `${zap.mode}  ${zap.selector}`).join('\n')}</pre>}
        {shown === 'styles' && <pre className="bend-read">{review.css}</pre>}
        {review.script && (
          <div className="bend-caution">
            <span className="bend-warning" role="img" aria-label="Take care">
              <Icon name="warning" />
            </span>
            <div>
              <strong>It also has a script, {scriptLines === 1 ? '1 line' : `${scriptLines} lines`}. It arrives off.</strong>
              <span>A script can read and change everything on {review.site}. Turn it on later only if you’ve read it or trust who made it.</span>
              <ScriptScan code={review.script} />
              <button className="btn small" onClick={toggle('script')}>
                Read the Script
              </button>
            </div>
          </div>
        )}
        {shown === 'script' && <pre className="bend-read">{review.script}</pre>}
        <SpaceChoiceRow label="Use it in" spaceName={state.blankWindow?.activeSpaceName ?? activeSpace(state).name} first="this" choice={spaces} onChange={setSpaces} />
        <div className="actions bend-actions">
          <span className="spacer bend-sub">
            {review.moreInFile ? `${review.moreInFile} more in this file. ` : ''}
            Change or remove it any time in Library, under Bends.
          </span>
          <button className="btn" onClick={() => answer(false)}>
            {review.moreInFile ? 'Skip' : 'Cancel'}
          </button>
          <button className="btn primary" onClick={() => answer(true)}>
            Add Bend
          </button>
        </div>
      </div>
    </Dialog>
  )
}
