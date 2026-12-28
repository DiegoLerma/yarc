import type { ShownSite } from '../../shared/types'
import { displayHost } from './api'
import { Icon } from './icons'
import './host-name.css'

export function NotSecure() {
  return (
    <>
      <Icon name="unlock" size={13} />
      <span className="not-secure">Not Secure</span>
    </>
  )
}

/** Too long for its place, a site's name loses its front: the end says whose site it is. */
export function HostName({ url, site }: { url: string; site?: ShownSite }) {
  return (
    <span className="host-name">
      {site ? (
        <bdi>
          {site.before}
          <b>{site.owner}</b>
        </bdi>
      ) : (
        displayHost(url)
      )}
    </span>
  )
}
