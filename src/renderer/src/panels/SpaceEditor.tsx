import Harbour from '../sea/Harbour'
import { GalleryImage, savePhoto } from '../sea/Gallery'
import { GalleryPicker, preparePhoto } from './GalleryPicker'
import type { GalleryChoice } from '../../../shared/gallery'
import { Sea } from '../sea/Sea'
import { seaAt } from '../../../shared/sea'
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { AGENT_LEVELS } from '../../../shared/agent'
import { clockText, dayOf, FIXED_DAY, zoneOfThisComputer } from '../../../shared/sun'
import { placeOfZone } from '../../../shared/zone-places'
import type { AgentAccess, AppState, Space } from '../../../shared/types'
import { cx, dispatch } from '../api'
import { Icon } from '../icons'
import { CustomColor } from './ColorPicker'
import { firstGrapheme, SPACE_COLORS } from './util'
import './panels.css'
import './editors.css'
import './bends.css'

const EMOJI = [
  '🏠', '💼', '🎨', '🎮', '🎵', '📚', '🧪', '💻', '🛠️', '🚀',
  '🌱', '🌊', '🔥', '⭐', '🌙', '☀️', '❤️', '🍀', '🍕', '☕',
  '✈️', '🏃', '🧘', '🐶', '🐱', '🦊', '📷', '🎬', '📝', '💡',
  '💰', '🛒', '📈', '🎓', '🧠', '⚽', '🏔️', '🎧', '🧩', '🔒'
]

const HEX = /^#[0-9a-f]{6}$/i

type Appearance = NonNullable<Space['appearance']> | ''

type Background = NonNullable<Space['background']> | ''

const BACKGROUNDS: { value: Background; label: string }[] = [
  { value: '', label: 'Colour' },
  { value: 'sea', label: 'Sea' },
  { value: 'harbour', label: 'Harbour' },
  { value: 'gallery', label: 'Gallery' }
]

const APPEARANCES: { value: Appearance; label: string }[] = [
  { value: '', label: 'Automatic' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' }
]

export function SpaceEditor({ state, close, spaceId, day }: { day: number; state: AppState; close: () => void; spaceId?: string }) {
  const space = spaceId ? state.spaces.find((s) => s.id === spaceId) : undefined
  const isNew = !space
  const used = new Set(state.spaces.map((s) => s.color))

  const [name, setName] = useState(space?.name ?? '')
  const [emoji, setEmoji] = useState(space?.emoji ?? '')
  const [color, setColor] = useState(space?.color ?? SPACE_COLORS.find((c) => !used.has(c)) ?? SPACE_COLORS[0])
  const [color2, setColor2] = useState(space?.color2 ?? '')
  const [appearance, setAppearance] = useState<Appearance>(space?.appearance ?? '')
  const [background, setBackground] = useState<Background>(space?.background ?? '')
  const [followedSunAtOpen] = useState(state.settings.seaFollowsSun)
  const [followsSun, setFollowsSun] = useState(followedSunAtOpen)
  const [profileId, setProfileId] = useState<string>(space?.profileId ?? 'new')
  const [profileName, setProfileName] = useState('')
  const [agentAccess, setAgentAccess] = useState<AgentAccess | '' | undefined>()
  const shownAgentAccess = agentAccess ?? space?.agentAccess ?? ''

  const [gallery, setGallery] = useState<GalleryChoice | undefined>(space?.background === 'gallery' ? space.gallery : 'seto')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const photo = useRef<Blob | undefined>(undefined)
  const mounted = useRef(true)
  const preview = gallery && typeof gallery === 'object' && gallery.local?.startsWith('blob:') ? gallery.local : undefined
  const missing = useCallback(() => setError('Couldn’t load this image. Choose another or a coast.'), [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.repeat && !event.defaultPrevented && !document.querySelector(':popover-open')) close()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [close])
  useEffect(() => () => { mounted.current = false }, [])
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])
  useEffect(() => {
    if (HEX.test(color)) dispatch({
      type: 'previewSpaceColors', spaceId: space?.id, color, color2: HEX.test(color2) ? color2 : undefined,
      background, gallery: background === 'gallery' ? gallery : undefined
    })
  }, [color, color2, background, gallery])

  const pickPhoto = async (file: File) => {
    setBusy(true)
    setError(undefined)
    try {
      const { blob, dark } = await preparePhoto(file)
      if (!mounted.current) return
      photo.current = blob
      setGallery({ local: URL.createObjectURL(blob), dark })
    } catch {
      setError('Couldn’t open this image. Choose a JPG, PNG or WebP up to 25 MB.')
    } finally {
      setBusy(false)
    }
  }

  const fallbackName = `Space ${state.spaces.length + 1}`
  const usersOf = (id: string) => state.spaces.filter((s) => s.id !== space?.id && s.profileId === id)
  const profileChanged = !!space && profileId !== space.profileId
  const profileChoices = [
    ...(isNew ? [{ id: 'new', name: 'New profile', detail: 'Its own logins, history and extensions' }] : []),
    ...state.profiles.map((p) => {
      const users = usersOf(p.id).map((s) => s.name).join(', ')
      return { id: p.id, name: p.name, detail: users && `${isNew ? 'Shared with' : 'Also used by'} ${users}` }
    })
  ]

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    let choice = background === 'gallery' ? gallery : undefined
    if (typeof choice === 'object' && preview && photo.current) {
      setBusy(true)
      try {
        choice = { local: await savePhoto(photo.current), dark: choice.dark }
        if (!mounted.current) return
      } catch {
        setBusy(false)
        setError('Couldn’t save this image. Try again or pick a coast.')
        return
      }
    }
    const n = name.trim() || space?.name || fallbackName
    const c = HEX.test(color) ? color : (space?.color ?? SPACE_COLORS[0])
    const c2 = HEX.test(color2) ? color2 : ''
    if (followsSun !== followedSunAtOpen) dispatch({ type: 'settings', patch: { seaFollowsSun: followsSun } })
    if (space) {
      dispatch({ type: 'updateSpace', id: space.id, name: n, emoji, color: c, color2: c2, appearance, background, gallery: choice, profileId: profileChanged ? profileId : undefined, agentAccess })
    } else {
      dispatch({
        type: 'createSpace',
        name: n,
        emoji: emoji || undefined,
        color: c,
        color2: c2 || undefined,
        appearance: appearance || undefined,
        background: background || undefined,
        gallery: choice,
        profileId: profileId === 'new' ? 'new' : profileId,
        profileName: profileId === 'new' ? profileName.trim() || n : undefined
      })
    }
    close()
  }

  const remove = () => space && dispatch({ type: 'deleteSpace', id: space.id, ask: true })

  return (
    <div className="panel sheet space-editor">
      <form className="contents" onSubmit={submit}>
        <header>
          <span>{isNew ? 'New Space' : 'Edit Space'}</span>
          <span className="spacer" />
          <button type="button" className="icon-btn" title="Cancel" onClick={close}>
            <Icon name="x" />
          </button>
        </header>
        <div className="body">
          <div className="space-identity">
            <SpaceEmoji emoji={emoji} onChange={setEmoji} />
            <label className="field">
              <span>Name</span>
              <input
                className="text-input name-input"
                autoFocus
                placeholder={space?.name ?? fallbackName}
                value={name}
                onChange={(e) => setName(e.target.value)}
                onFocus={(e) => e.currentTarget.select()}
              />
            </label>
          </div>

          <div className="field">
            <span>Background</span>
            <div className="background-picks" role="radiogroup" aria-label="Background">
              {BACKGROUNDS.map(({ value, label }) => (
                <button type="button" role="radio" aria-checked={background === value} key={label} className={cx(background === value && 'on')} onClick={() => setBackground(value)} disabled={busy}>
                  <span className="landscape-pick" aria-hidden="true">
                    {value === 'sea' && <Sea view={seaAt(14.6, FIXED_DAY)} moving={false} water={color} sky={color2 || undefined} />}
                    {value === 'harbour' && <Harbour clock={{ hours: 20.67, day: FIXED_DAY }} localDay={1} moving={false} sidebar={0} home={{ x: 0, y: 0, width: 800, height: 500 }} />}
                    {value === 'gallery' && <GalleryImage choice={gallery} day={day} small onMissing={missing} />}
                    {!value && <span className="colour-sample" />}
                  </span>
                  <span className="landscape-pick-title">{label}{background === value && <Icon name="check" size={14} stroke={2.5} />}</span>
                </button>
              ))}
            </div>
          </div>

          {background === 'gallery' && (
            <GalleryPicker value={gallery ?? 'seto'} day={day} busy={busy} error={error} canPick={!state.incognito} onFile={pickPhoto}
              onChange={(choice) => {
                setError(undefined)
                photo.current = undefined
                setGallery(choice)
              }} />
          )}
          {background === 'sea' ? (
            <>
              <div className="field">
                <span>Sea</span>
                <ColorRow label="Sea" value={color} onChange={setColor} />
              </div>
              <div className="field">
                <span>Sky</span>
                {color2 ? (
                  <>
                    <ColorRow label="Sky" value={color2} onChange={setColor2} />
                    <button type="button" className="btn small add-color" onClick={() => setColor2('')}>
                      Sky of the hour
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn small add-color" onClick={() => setColor2(color)}>
                    <Icon name="plus" size={13} /> Sky color
                  </button>
                )}
              </div>
            </>
          ) : background === 'harbour' || background === 'gallery' ? (
            <div className="field">
              <span>Accent</span>
              <ColorRow label="Accent" value={color} onChange={setColor} />
            </div>
          ) : (
            <div className="field">
              <span>Color</span>
              <ColorRow label="Color" value={color} onChange={setColor} />
              {color2 ? (
                <>
                  <div className="second-color">
                    <span>Second color</span>
                    <button type="button" className="btn small" onClick={() => setColor2('')}>
                      Remove
                    </button>
                  </div>
                  <ColorRow label="Second color" value={color2} onChange={setColor2} />
                </>
              ) : (
                <button type="button" className="btn small add-color" onClick={() => setColor2(SPACE_COLORS.find((c) => c !== color.toLowerCase())!)}>
                  <Icon name="plus" size={13} /> Second color
                </button>
              )}
            </div>
          )}

          {background !== 'gallery' && (background ? (
            <div className="field">
              <span>Sunrise and sunset</span>
              <label className="sun-row">
                <span className="sun-text">
                  <strong>Follow the sun where I am</strong>
                  <small>{sunLine(followsSun)}</small>
                  <small>Applies to Sea and Harbour in every space.</small>
                </span>
                <input type="checkbox" role="switch" className="bend-switch" aria-label="Follow the sun where I am" checked={followsSun} onChange={(event) => setFollowsSun(event.target.checked)} />
              </label>
            </div>
          ) : (
            <div className="field">
              <span>Appearance</span>
              <div className="segmented compact" role="radiogroup" aria-label="Appearance">
                {APPEARANCES.map(({ value, label }) => (
                  <button type="button" role="radio" aria-checked={appearance === value} key={label} className={cx(appearance === value && 'on')} onClick={() => setAppearance(value)}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ))}

          {space && state.settings.agentControl && (
            <div className="field">
              <span>AI apps</span>
              <div className="segmented compact" role="radiogroup" aria-label="AI apps">
                {AGENT_LEVELS.map(({ value, label }) => (
                  <button type="button" role="radio" aria-checked={shownAgentAccess === value} key={label} className={cx(shownAgentAccess === value && 'on')} onClick={() => setAgentAccess(value)}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="field">
            <span>Profile</span>
            <div className="segmented" role="radiogroup" aria-label="Profile">
              {profileChoices.map((p) => (
                <button type="button" role="radio" aria-checked={profileId === p.id} key={p.id} className={cx(profileId === p.id && 'on')} onClick={() => setProfileId(p.id)}>
                  {p.name}
                  {p.detail && <small>{p.detail}</small>}
                </button>
              ))}
            </div>
          </div>
          {isNew && profileId === 'new' && (
            <label className="field">
              <span>Profile name</span>
              <input className="text-input" placeholder={name.trim() || fallbackName} value={profileName} onChange={(e) => setProfileName(e.target.value)} />
            </label>
          )}
          {isNew && profileId !== 'new' && (
            <p className="note" style={{ margin: 0 }}>
              The new space shares logins, cookies, history, favorites and extensions with the spaces on this profile.
            </p>
          )}
          {profileChanged && (
            <p className="note warn" style={{ margin: 0 }}>
              Open tabs in this space will reload with the other profile's logins and cookies, and the favorites row will change.
            </p>
          )}
        </div>
        <div className="actions">
          {space && (
            <button type="button" className="btn danger" onClick={remove} disabled={state.spaces.length <= 1} title={state.spaces.length <= 1 ? 'You need at least one space' : undefined}>
              Delete space…
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" disabled={busy} className="btn primary">
            {isNew ? 'Create space' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  )
}

function SpaceEmoji({ emoji, onChange }: { emoji: string; onChange: (value: string) => void }) {
  const id = useId()
  const picker = useRef<HTMLDivElement>(null)
  const [custom, setCustom] = useState('')

  function pick(value: string) {
    onChange(value)
    picker.current?.hidePopover()
  }

  return (
    <div className="field">
      <span>Icon</span>
      <button className="emoji-toggle" type="button" popoverTarget={id} aria-label={`Change space icon${emoji ? ', ' + emoji : ''}`}>
        {emoji || <Icon name="plus" size={18} />}
        <Icon name="down" size={13} />
      </button>
      <div
        id={id}
        ref={picker}
        popover="auto"
        className="space-emoji-picker"
        role="group"
        aria-label="Space icon"
        onBeforeToggle={(event) => {
          if (event.newState === 'open') setCustom(EMOJI.includes(emoji) ? '' : emoji)
        }}
      >
        <div className="emoji-heading">
          <strong>Emoji</strong>
          <button type="button" disabled={!emoji} onClick={() => pick('')}>Remove</button>
        </div>
        <div className="emoji-grid">
          {EMOJI.map((item) => (
            <button type="button" key={item} aria-pressed={emoji === item} onClick={() => pick(item)}>
              {item}
            </button>
          ))}
        </div>
        <div className="emoji-custom">
          <label htmlFor={id + '-custom'}>Custom emoji</label>
          <input
            id={id + '-custom'}
            value={custom}
            placeholder="Paste emoji"
            onChange={(event) => setCustom(firstGrapheme(event.target.value))}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              event.preventDefault()
              if (custom) pick(custom)
            }}
          />
          <button type="button" disabled={!custom} onClick={() => pick(custom)}>Use</button>
        </div>
      </div>
    </div>
  )
}

function sunLine(followsSun: boolean): string {
  const zone = zoneOfThisComputer()
  const fixed = `the sun rises at ${clockText(FIXED_DAY.sunrise)} and sets at ${clockText(FIXED_DAY.sunset)} all year`
  if (!placeOfZone(zone)) return `YARC doesn't know where the time zone ${zone} is, so ${fixed}.`
  if (!followsSun) return `Off: ${fixed}. Turn on to use the real times for your time zone, ${zone}.`
  const today = dayOf(new Date(), true, zone)
  const times = today.held
    ? `The day where you are is very long or very short now, so the sea keeps a sunrise at ${clockText(today.sunrise)} and a sunset at ${clockText(today.sunset)}`
    : `Today the sun rises at ${clockText(today.sunrise)} and sets at ${clockText(today.sunset)}`
  return `${times}. Worked out on this computer from its time zone, ${zone}. Nothing is sent anywhere.`
}

function ColorRow({ label, value, onChange }: { label: string; value: string; onChange: (hex: string) => void }) {
  return (
    <div className="color-row" role="group" aria-label={label}>
      {SPACE_COLORS.map((c) => (
        <button
          type="button"
          key={c}
          className={cx('sw', value.toLowerCase() === c && 'on')}
          style={{ background: c }}
          title={c}
          aria-label={`${label} ${c}`}
          onClick={() => onChange(c)}
        />
      ))}
      <CustomColor color={value} onChange={onChange} />
      <span className="hex">{value}</span>
    </div>
  )
}
