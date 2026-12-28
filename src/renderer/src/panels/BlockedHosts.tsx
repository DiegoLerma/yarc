import type { AppState } from '../../../shared/types'

const SHOWN_HOSTS = 8

export function BlockedHosts({ hosts }: { hosts: AppState['blockedHosts'] }) {
  const hidden = hosts.slice(SHOWN_HOSTS)
  return (
    <>
      {hosts.slice(0, SHOWN_HOSTS).map((row) => (
        <div key={row.host} className="adblock-host">
          <span className="popover-label">{row.host}</span>
          <span className="adblock-count">{row.count}</span>
        </div>
      ))}
      {hidden.length > 0 && (
        <div className="adblock-host">
          <span className="popover-label">{hidden.length} more sites</span>
          <span className="adblock-count">{hidden.reduce((sum, row) => sum + row.count, 0)}</span>
        </div>
      )}
    </>
  )
}
