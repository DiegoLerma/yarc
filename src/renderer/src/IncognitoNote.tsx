import type { CSSProperties } from 'react'
import './incognito-note.css'

export function IncognitoNote({ place }: { place: CSSProperties }) {
  return (
    <section className="incognito-note" aria-label="About this incognito window" style={place}>
      <dl>
        <dt>Forgotten when you close this window</dt>
        <dd>History, cookies and sign-ins</dd>
        <dt>Kept</dt>
        <dd>Files you download</dd>
        <dt>Still visible</dt>
        <dd>To the sites you visit and to your network</dd>
      </dl>
      <p>Extensions are off here, so your password manager is too.</p>
    </section>
  )
}
