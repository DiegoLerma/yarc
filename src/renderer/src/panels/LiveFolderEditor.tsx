import { useState, type FormEvent } from 'react'
import { cleanLiveSource, githubPreset, githubQuery, isRepoName, liveFolderName, type GitHubPreset } from '../../../shared/live-folders'
import { findFolder } from '../../../shared/tree'
import type { AppState, LiveSource } from '../../../shared/types'
import { activeSpace, dispatch } from '../api'
import { Icon } from '../icons'
import { Choice, type Option } from './Choice'
import { Dialog } from './Dialog'
import './panels.css'
import './editors.css'

const KINDS: Option<LiveSource['kind']>[] = [
  { value: 'github', label: 'GitHub pull requests', detail: 'From a search on github.com' },
  { value: 'feed', label: 'RSS or Atom feed', detail: 'Or a site that has one' }
]

const PRESETS: Option<GitHubPreset>[] = [
  { value: 'mine', label: 'Mine' },
  { value: 'review', label: 'Review requested' },
  { value: 'repo', label: 'A repository' },
  { value: 'custom', label: 'Any search' }
]

export function LiveFolderEditor({ state, close, folderId }: { state: AppState; close: () => void; folderId?: string }) {
  const space = activeSpace(state)
  const folder = folderId ? findFolder(space, folderId) : undefined
  const live = folder?.live
  const initial = live?.kind === 'github' ? githubPreset(live.query) : { preset: 'mine' as const, repo: '' }
  const profile = state.profiles.find((p) => p.id === space.profileId)

  const [name, setName] = useState(folder?.name ?? '')
  const [kind, setKind] = useState<LiveSource['kind']>(live?.kind ?? 'github')
  const [preset, setPreset] = useState<GitHubPreset>(initial.preset)
  const [repo, setRepo] = useState(initial.repo)
  const [custom, setCustom] = useState(live?.kind === 'github' ? live.query : 'is:pr is:open ')
  const [feed, setFeed] = useState(live?.kind === 'feed' ? live.url : '')

  const query = githubQuery(preset, repo, custom)
  const source: LiveSource = kind === 'github' ? { kind, query } : { kind, url: feed }
  const cleaned = cleanLiveSource(source)
  const valid = !!cleaned && (kind !== 'github' || preset !== 'repo' || isRepoName(repo))

  const submit = (e?: FormEvent) => {
    e?.preventDefault()
    if (!valid) return
    dispatch({ type: 'saveLiveFolder', id: folder?.id, name, source })
    close()
  }

  const remove = () => {
    if (!folder) return
    dispatch({ type: 'deleteFolder', id: folder.id })
    close()
  }

  return (
    <Dialog className="panel sheet live-folder-editor" aria-label={folder ? 'Edit Live Folder' : 'New Live Folder'}>
      <form className="contents" onSubmit={submit}>
        <header>
          <Icon name="liveFolder" />
          <span>{folder ? 'Edit Live Folder' : 'New Live Folder'}</span>
          <span className="spacer" />
          <button type="button" className="icon-btn" title="Cancel" onClick={close}>
            <Icon name="x" />
          </button>
        </header>
        <div className="body">
          <div className="field">
            <span>Fill it with</span>
            <Choice className="segmented" label="Source" value={kind} options={KINDS} onChange={setKind} />
          </div>

          {kind === 'github' ? (
            <>
              <div className="field">
                <span>Pull requests</span>
                <Choice className="segmented compact" label="Pull requests" value={preset} options={PRESETS} onChange={setPreset} />
              </div>
              {preset === 'repo' && (
                <label className="field">
                  <span>Repository</span>
                  <input className="text-input" autoFocus placeholder="owner/name or its github.com address" value={repo} onChange={(e) => setRepo(e.target.value)} />
                </label>
              )}
              {preset === 'custom' && (
                <label className="field">
                  <span>GitHub search</span>
                  <input className="text-input" autoFocus value={custom} onChange={(e) => setCustom(e.target.value)} />
                </label>
              )}
              <p className="note" style={{ margin: 0 }}>
                {preset !== 'custom' && query && <code>{query}</code>}
                {preset !== 'custom' && query && <br />}
                YARC asks github.com with the {profile?.name ?? 'space’s'} profile’s own login, so sign in to GitHub in this space to see your pull requests and private repositories.
              </p>
            </>
          ) : (
            <label className="field">
              <span>Feed or site address</span>
              <input className="text-input" autoFocus placeholder="https://example.com/feed.xml" value={feed} onChange={(e) => setFeed(e.target.value)} />
            </label>
          )}

          <label className="field">
            <span>Name</span>
            <input className="text-input" placeholder={cleaned ? liveFolderName(cleaned) : 'Live Folder'} value={name} onChange={(e) => setName(e.target.value)} />
          </label>

          <p className="note" style={{ margin: 0 }}>
            The folder refreshes every 10 minutes and when you open it. New items appear at the top; ones that are gone leave, unless their tab is open.
          </p>

          <div className="actions">
            {folder && (
              <button type="button" className="btn danger" onClick={remove}>
                Delete Live Folder
              </button>
            )}
            <span className="spacer" />
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn primary" disabled={!valid}>
              {folder ? 'Save' : 'Create Live Folder'}
            </button>
          </div>
        </div>
      </form>
    </Dialog>
  )
}
