import { clockText } from '../../../shared/sun'
import { COASTS } from '../../../shared/gallery'
import { arc } from '../api'
import { coastImage } from '../sea/Gallery'

export function GalleryPicture() {
  return (
    <div className="gallery-strip">
      {COASTS.map(({ id, name }) => (
        <figure key={id}>
          <img alt="" src={coastImage(id, true)} />
          <figcaption>{name}</figcaption>
        </figure>
      ))}
    </div>
  )
}

export function GallerySetup() {
  return (
    <section className="hs-fact">
      <h4>Choose a view</h4>
      <ol className="hs-numbered">
        <li>Open Edit Space and choose Gallery.</li>
        <li>Pick a coast or use your own image.</li>
        <li>Preview it behind the editor, then save.</li>
      </ol>
      <button className="hs-try" onPointerDown={(event) => event.stopPropagation()} onClick={() => void arc.canvasSpotlightAction('editSpace')}>
        Edit Space
      </button>
    </section>
  )
}

export function GalleryDaily() {
  return (
    <section className="hs-fact">
      <h4>A new coast each morning</h4>
      <p>Turn on Shuffle daily to visit all five coasts, one at a time. The view changes at {clockText(6)}.</p>
      <p>Want to stay? Choose the coast with the dashed outline.</p>
    </section>
  )
}

export function GalleryLocal() {
  return (
    <section className="hs-fact">
      <h4>A picture of your own</h4>
      <p>YARC keeps a copy on this computer. You can move the original.</p>
      <p>Only the built-in choices sync. On another computer, you can pick a different photo.</p>
    </section>
  )
}
