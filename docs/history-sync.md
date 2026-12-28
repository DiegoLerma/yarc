# History sync

History sync carries browsing history between a user's computers through a place they choose:
Google Drive, OneDrive or Dropbox (YARC signs in to them), iCloud Drive or any other folder
another app syncs, their own WebDAV server, or directly between computers on the same network.
There is no YARC server, account or telemetry: the maintainers never hold or see anyone's data,
and wherever the files are kept only ever sees encrypted files. Code: `src/main/sync/` (crypto,
log format, engine, the stores, Electron controller), `src/main/core/history.ts` (merge rules),
`src/shared/sync.ts` (record types and what they expose). Tests: `test/unit/sync.test.ts`,
`test/unit/sync-remote.test.ts`.

Why not something else: Chrome Sync is closed to other browsers and Google's My Activity has no
write API (`electron-notes.md` section 4); a YARC server would make the project responsible for
user data, which the maintainer refuses.

## Folder layout

The user picks a folder. If it already has `sync.json`, that's the sync folder; if it's empty, it
becomes one; otherwise YARC uses (or creates) `YARC Sync` inside it.

```
sync.json                                 plain JSON: format, random folder ID, scrypt salt and parameters,
                                          a check value, and the keyring (sealed)
profiles/<device>                         sealed: the profiles that device syncs (sync key + name)
devices/<device>                          sealed: what that device is called, and whether it's a Mac, Windows or Linux
sidebar/<device>                          sealed, gzipped: that device's entries for spaces, pinned tabs and settings
history/<profile key>/<device>/<chunk>    sealed, gzipped runs of history records
```

Every name below the top level is a random 128-bit hex ID: device IDs are per installation
(`<userData>/Sync/device.json`), profile keys are per synced profile (`Profile.syncKey` in
`state.json`), chunk names are random. Names that don't look like that (`.DS_Store`, Dropbox
conflict copies, our own `.<id>.tmp` files while writing) are ignored.

Each device writes **only its own files** and never edits a chunk after writing it (compaction
writes a new chunk, then deletes the old ones). Writes go to a temporary name and are renamed into
place. So sync services never see two devices editing one file. The only shared file is
`sync.json`, written when a folder is created and when the password changes.

## Encryption

- **Key derivation:** `scrypt(password NFC-normalized, salt, N=2^17, r=8, p=1)` → 32-byte master
  key (about 0.3 s and 128 MB once per device; parameters are stored in `sync.json`, so they can
  be raised later). HKDF-SHA256 derives two subkeys: the **check value** (stored in `sync.json`;
  a mismatch means a wrong password, so a wrong password is never confused with damaged data) and
  the **keyring key**.
- **Keyring:** random 256-bit data keys, oldest first, sealed with the keyring key. Data is
  sealed with the newest key.
- **Sealing:** AES-256-GCM, a random 96-bit nonce per file. Layout: `version (1) | key id (8) |
  nonce (12) | ciphertext | tag (16)`. The header and the file's place in the folder
  (`history/<profile>/<device>`, `profiles/<device>`, `devices/<device>`) are authenticated, so a file moved to
  another log, cut short or changed in any byte is rejected.
- **Password change:** a new salt and master key, and a **new data key** appended to the
  keyring, which is re-sealed. Old keys stay so other devices' older files remain readable; the
  device that changed the password re-encrypts its own log with the new key. Other devices notice
  that their saved master key no longer matches the check value and ask for the new password.
  Two devices changing the password at the same moment: the last `sync.json` written wins.
- **Forgotten password:** it can't be recovered. A device that still syncs has the key saved and
  only asks for the new password when changing it, so the old one isn't needed there. With no such
  device, *Forgot the Password?* in setup starts over: the files of the sync kept there are removed
  (`removeSyncFiles`, `RemoteMirror.clear`) and a new `sync.json` with a new folder ID is written.
  Each device still has its own history and sends it again; the others ask for the new password.
- **Empty password:** allowed. Files are still sealed, but the key comes from an empty password,
  so anyone who can open the folder can read them. Settings then lists exactly what is exposed;
  that list is `syncExposure()` in `src/shared/sync.ts`, keyed by record type, so a new kind of
  synced data can't be added without saying what it exposes.
- **Saved key:** each device keeps the master key (never the password) in
  `<userData>/Sync/key.json`, wrapped with Electron's `safeStorage` on Windows (DPAPI) and Linux
  (Secret Service). **Not on macOS:** `safeStorage` uses a "YARC Safe Storage" keychain item, and
  without an Apple Developer ID macOS asks for the login password after every update
  (`electron-notes.md` section 8). There the file is plain (mode 0600), next to `history.sqlite`
  and the cookies, which aren't encrypted either, so it exposes nothing that isn't already there.

## The log

A record is one of (`SyncRecord` in `src/shared/sync.ts`):

| Kind | Fields | Meaning |
| --- | --- | --- |
| `visit` | url, title, time | a page visit |
| `title` | url, title, time | the page's title changed after the visit was sent |
| `delete` | url, time | every visit to `url` at or before `time` is gone |
| `clear` | time | every visit at or before `time` is gone |
| `clear-since` | since, time | every visit from `since` up to `time` is gone (Clear Browsing Data with a range) |

A device numbers its records 1, 2, 3, … per profile. A chunk holds the records `first..last`
(gzipped JSON, then sealed). Local changes are sent about 10 seconds after they happen, at most
5,000 records per chunk, and whatever is left when YARC quits.

**Reading:** for every other device, a reader keeps a cursor (the last record applied) in its own
`history.sqlite`, plus the chunk files it has already read. New chunks are decrypted and applied
in order of `first`; one that starts after `cursor + 1` waits for the missing chunk (sync services
don't deliver files in order). A chunk that can't be decrypted yet (still downloading, cut short)
is retried on the next pass. Records and the cursor move in one SQLite transaction.

**Merge rules** (`History.applyRemote`):

- A replayed record (seq at or below the cursor) is skipped, so a visit is never counted twice.
- A visit with the same URL and time as one already stored is skipped: that's the same visit
  sent again (sync was turned off and on with another folder).
- `delete`, `clear` and `clear-since` remove the visits they match and stay as **tombstones**, so a
  visit they match that arrives later from a device that was offline is removed too.
- A chunk with a `clear-since` in it has version 2. A YARC from before that record can't read it, so
  it waits there, and applies it and everything after it once it is updated. Skipping the record
  would have left those pages on that computer for good.
- **Clock skew:** each history has a clock that is this computer's time but never earlier than
  the newest timestamp merged from another device. So anything done here after seeing another
  device's deletion is stamped after it, even if this computer's clock is behind. Timestamps more
  than 24 hours in the future don't move the clock, so one device with a wrong date can't drag
  the others along (its records still sync).
- Concurrent changes (a visit here and a deletion there, neither device having seen the other)
  are ordered by those timestamps.

**Growth:** history is never pruned, so a log grows with the history it carries, but not beyond
it. Once a device has 16 chunks smaller than 1 MB, it merges them into one, dropping visits that a
deletion or clear removed, deletions older than a later full clear, and superseded title changes. The
merged chunk covers the same sequence numbers, so other devices' cursors stay valid.

**Profiles:** `profiles/<device>` lists the profiles a device syncs. When a device joins, each
local profile takes the key of a profile with the same name (case-insensitive) on another device;
one without a match gets a new key and starts its own synced history. The key is kept in
`state.json`, so renaming a profile later doesn't break the link. Each profile has a switch in
Settings → Sync; off stops its sync and forgets its bookkeeping, and on picks up where it was.

**Devices:** a visit merged from another device keeps that device's ID (`visits.device` in
`history.sqlite`; empty for a visit made or imported here), so the History tab can say where a
visit was made and show one computer's. `devices/<device>` gives the ID a name: the computer's
network name without its domain, or what the user typed in Settings → Sync (kept in
`<userData>/Sync/device.json` with the ID, at most 40 characters), and its kind. It's rewritten
only when the name or the key changes, and read on every pass; what another device wrote is only
trusted as a name of that length and a known kind. A device on an older YARC has no file and shows
as *Another computer*; an older YARC ignores the `devices` folder (it copies and removes only the
paths it knows). Visits merged before YARC kept the device are labelled once per history
(`SyncEngine.labelReceived`, flag `labelled` in `sync_meta`): for every device this history has
read from, the visits in its chunks still in the folder are matched on URL and time, skipping
visits that are also in this computer's own log (both computers imported the same browser's
history: those were made here). The flag is set once every chunk could be read; until then it's
tried once per launch.

**What's not synced:** incognito windows (they are a separate `Browser` whose `Profiles` never
reach the sync code; `History(undefined)` lives in memory), what the command bar learned from the
rows you pick (`core/picks.ts`), Today tabs, canvases, extensions and site permissions.

## Spaces, pinned tabs and settings

On by default while sync is on; a switch in Settings → Sync turns it off (`Settings.syncSpaces`).
Code: `src/main/sync/sidebar-map.ts` (the merge, pure), `space-link.ts` (the first sync),
`sidebar.ts` (files and timing); tests: `test/unit/sidebar-sync.test.ts`, `test/e2e/spaces-sync.spec.ts`.

**Model:** the sidebar is flattened into keys, each a last-writer-wins value with a time and the
device that wrote it (`null` = deleted, kept as a tombstone):

| Key | Value |
| --- | --- |
| `profile/<sync key>` | the profile's name |
| `space/<id>` | name, emoji, colors, appearance, its profile's sync key |
| `spaces` | the order of the spaces |
| `node/<id>` | a pinned tab (address, renamed title) or folder (name, live source), and its parent: a space or folder |
| `children/<space or folder>` | the order of what's in it |
| `favorite/<id>`, `favorites/<sync key>` | a profile's favorites, and their order |
| `look/<id>` | a tab's page title and icon, sent once, not each time they change |
| `bend/<id>` | one whole Bend (`docs/bends.md`): its sites, conditions, look, zaps, styles and script. Its Spaces are space ids, which are the same on every computer once spaces are linked. Never whether its script runs on a computer: that switch, version history and zap counts stay on each one |
| `setting/<name>` | search engine, archive time, Little Window and Peek, theme, ad blocking and its allowlist, AI hints and the sites they are off on, floating videos, Traffic Control rules; `setting/shortcuts/mac` and `/other` keep shortcuts per kind of computer (Cmd vs Ctrl) |

**A pass:** compare what the sidebar says now with the map it was last made from
(`<userData>/Sync/sidebar.json`); every value that changed gets a new entry stamped with this
device and a time later than anything merged so far (the clock rule of history, above). Then merge
every device's `sidebar/<device>` file, newest entry per key, and if anything changed, rebuild the
sidebar from the merged map, keeping the objects of tabs that stay so their open pages stay open.
Each device's file holds only the winning entries it wrote, so it shrinks when others' edits win.

- A move is the node's new parent. Two computers adding to the same folder at once: one order
  wins, and what it lacks but belongs there goes after it, so neither addition is lost.
- Anything the map has never heard of (new here, a canvas, a Today tab) keeps its place.
- A node whose parent was deleted on another computer meanwhile is dropped.
- A Bend is one record, so the newest change to it wins whole; a deleted Bend is a tombstone and goes on the other computers too. Its tombstone is `{ gone: true }`, not `null`: a YARC from before Bends writes `null` over records it doesn't know, and that must not delete anything. A record this version can't read as a Bend (a newer format, or damage) is left as it is: not shown, not deleted, not overwritten, also when this computer has a Bend with the same id, whose own edits then stay here until the record can be read. A field a newer version added to a Bend stays in its record until the Bend is edited here; that edit writes the Bend as this version knows it, and the field is lost, which is accepted. A Bend arriving with a script arrives with it off, and one whose script changed on another computer is off again here (`Bends.takeSynced` in `src/main/features/bends.ts`; tests: `test/unit/bends-sync.test.ts`, `test/e2e/bends-sync.spec.ts`).
- A space's profile is its sync key: a space from another computer with a key this one doesn't
  have brings a new profile. A profile is only deleted here when another computer deleted it.

**The first sync** (`space-link.ts`): a computer with only the space a new install starts with
takes the synced spaces as they are. One with spaces of its own, joining a sync that has spaces it
doesn't, shows *Link your spaces*: the user picks, per space here, the synced space it is (same
name preselected) or keeps it separate. A linked space takes the synced space's place, name and
colors; its pinned tabs and folders go into it, without the ones it already has (same address,
same folder name), and its profile takes the synced profile's key if no other profile here has it
(that profile's history then starts over under the new key). Settings come from the sync.

## When things happen

- When *Sync Now* in Settings → Sync is clicked.
- At launch, with the saved key; when the folder changes (`fs.watch`, recursive; our own writes
  are ignored); when a YARC window gains focus (at most every 30 s); every 5 minutes as a
  fallback for missed watch events.
- **iCloud Drive** on macOS before 14 replaces evicted files with `.<name>.icloud` placeholders:
  YARC asks for them with `brctl download` and picks them up when they arrive. On newer macOS,
  evicted files are "dataless" and download when read; reads are asynchronous, so a slow
  download doesn't freeze the app.
- If the folder disappears (a drive unplugged, a cloud app signed out), sync pauses and Settings
  says so.

## Cloud drives and your own server

Settings → Sync asks for a place first and recommends one (`SyncOff` in
`src/renderer/src/panels/SyncSettings.tsx`). On a Mac with iCloud Drive it asks which computers
will sync: only Macs recommends iCloud Drive (one click: its `YARC Sync` folder); a Mac with
Windows or Linux, like any Windows or Linux computer, recommends the cloud drives this build has
an app registration for (`availableDrives()`), or a synced folder while it has none. The other
places follow under "Or keep it in", and your own server and nearby computers under "Or with no
external service".

After the place, the next step depends on what is found there (`existing` in the status): no sync
yet asks for a new password, typed twice, and an empty one only after choosing *Sync without a
password*; a sync that is found asks whether to use it, with its password, or to keep this
computer separate, which goes back to the places because a place holds one sync.

For a cloud drive or a server, YARC keeps a copy of the sync folder in `<userData>/Sync/Remote`
and the engine works on the copy; `remote.ts` moves the encrypted files between the copy and the
store (`RemoteStore`: list, read, write, remove), by the same rules as nearby sync below: a
computer uploads only its own files and `sync.json`, downloads the others' new and changed files,
and drops copies their owner removed. Its own files come back only when the copy was cleared (sync
turned off and on), so its log numbering continues. `sync.json` from the store replaces the copy's
unless the copy holds the same sync after a later password change, not yet uploaded. Each pass:
fetch, then the engine, then upload. Nothing announces changes in a store, so it's checked on
focus (at most every 30 s) and every 5 minutes. What's waiting at quit is written to the copy and
uploaded at the next launch.

| | Where the files go | Access YARC asks for |
| --- | --- | --- |
| Google Drive | The hidden app data folder; each file named by its path | `drive.appdata` (only its own hidden folder), `openid email` to show the account |
| OneDrive | `Apps/YARC` in the user's OneDrive (Microsoft Graph app folder) | `Files.ReadWrite.AppFolder`, `offline_access`, `openid email` |
| Dropbox | `Apps/YARC` in the user's Dropbox (app folder app) | `files.metadata.read`, `files.content.read`, `files.content.write`, `account_info.read` |
| Your own server | `YARC Sync` inside the WebDAV folder the user names | its user name and password (HTTP Basic); `http://` only on the local network |

- **Signing in** (`oauth.ts`) is the installed-app flow (RFC 8252). YARC is itself a browser, so
  the sign-in page opens in a tab of the current space (with the accounts already signed in
  there), Settings closes to a *Signing in…* pill in the sidebar, and the tab closes and Settings
  comes back when the provider returns to `http://localhost:47392/callback` (YARC listens there
  for up to 10 minutes, on IPv4 and IPv6), with PKCE and a random state. The refresh token, or the
  server's password, is saved with the sync key in `Sync/key.json` (the same protection, see
  below); access tokens live in memory only. A revoked sign-in or a refused password locks sync
  until the user signs in again.
- **A cloud drive's own app is a different place.** The Google Drive app's folder can't meet a
  Google Drive sign-in (the app data folder isn't visible), so the folder picker suggests other
  sync apps instead. iCloud Drive has no API for this, so it's folder-only.

## Registering YARC with the cloud drives

The drives are offered only once `src/main/sync/cloud-drives.ts` has YARC's client IDs. They are
public by design (every installed copy carries them). Each registration uses the redirect address
`http://localhost:47392/callback`.

- **Google Drive:** in Google Cloud Console, create a project, enable the Google Drive API,
  configure the OAuth consent screen (external; scopes `openid`, `email`, `.../auth/drive.appdata`,
  all non-sensitive, so no security review), and create an OAuth client of type *Desktop app*. Put
  its client ID in `GOOGLE_CLIENT_ID`, and its client secret in the repository's Actions secret
  `GOOGLE_CLIENT_SECRET`, not in git: Google says an installed app's secret isn't one, but GitHub's
  secret scanning flags it. Release builds bake it in (`electron.vite.config.ts`); other builds
  don't offer Google Drive unless `GOOGLE_CLIENT_SECRET` is set when building. Publishing the
  consent screen needs a homepage, privacy policy and terms: `docs/site`, published to
  `https://yenebeb.github.io/yarc/` by `pages.yml` (authorized domain `yenebeb.github.io`; no
  logo, which would start a brand review). While it's in testing, only listed test users can sign
  in and refresh tokens expire after 7 days.
- **OneDrive:** in the Microsoft Entra admin center, register an app for *accounts in any
  organizational directory and personal Microsoft accounts*, add the platform *Mobile and desktop
  applications* with redirect URI `http://localhost:47392/callback` (Microsoft ignores a localhost
  port but not the path), turn on *Allow public client flows*, and add the delegated Graph
  permissions `Files.ReadWrite.AppFolder`, `offline_access`, `openid`, `email`. Put the
  application (client) ID in `MICROSOFT_CLIENT_ID`. The app's display name names the folder
  (`Apps/<name>`), so call it YARC.
- **Dropbox:** in the Dropbox App Console, create a *Scoped access* app with *App folder* access
  named YARC, tick the four permissions in the table above, add the redirect URI
  `http://localhost:47392/callback`, and allow PKCE (no secret). Put the app key in
  `DROPBOX_APP_KEY`. Until it's approved for production, only 500 users can link it.

## Nearby computers (proof of concept)

`src/main/sync/nearby.ts`. Sync without a cloud folder: computers on the same network copy the
folder between themselves. Each computer keeps a private copy in `<userData>/Sync/Nearby`; the
engine reads and writes it exactly like a cloud folder, so the encryption, the logs and the
merge rules above are unchanged. Only the transport differs.

- **Finding each other:** a UDP multicast beacon (`239.255.89.65:47391`, TTL 1, so it never
  leaves the local network) every 5 s on every IPv4 interface. It carries a group ID (8 bytes of
  an HMAC of the pairing key), a random per-launch ID and a TCP port; nothing readable, and
  nothing that stays the same across launches except the group ID.
- **Pairing key:** scrypt of the password with a fixed salt (`yarc-sync nearby v1`), so a
  computer that doesn't have `sync.json` yet derives the same key. Because of that, an empty
  password is refused for nearby sync.
- **Connection:** the computer with the lower launch ID connects. Both send a fresh X25519 key;
  the connection keys are HKDF(X25519 secret, salt = pairing key, info = both nonces and keys),
  one per direction, AES-256-GCM with a counter nonce. A computer without the password can't
  read or send anything. Limit: someone on the network who actively sits in the middle of a
  connection can try passwords offline against it (a PAKE such as CPace would fix that); a
  passive listener can't.
- **What's copied:** each side sends a list of its files with a content hash, asks for what it
  lacks, and gets it. A computer is the only source for its own logs, profile list and name; copies of
  another computer's files are dropped when their owner no longer lists them (compaction).
  `sync.json` is taken when this computer has none, or when it's the same sync with a higher
  `generation` (bumped by every password change).
- **Password change:** the computer that changes it keeps listening under the old pairing key
  too, so the others get the new `sync.json`, lock, and ask for the new password.
- **Two separate syncs with one password** (both computers chose "Start a new sync"): they find
  each other, see different folder IDs, and Settings says so; nothing is mixed.
- **Not yet:** syncing over the internet (computers must be on the same network at the same
  time), a third computer relaying while the owner is offline is fine for logs but its deletions
  wait for the owner, and the first-launch prompts: macOS asks for **Local Network** access
  (System Settings → Privacy & Security → Local Network), Windows Defender Firewall asks to allow
  YARC on private networks.

## Turning it off

Settings → Sync → off: this device forgets its saved key and sign-in, cursors and tombstones
(which hold deleted URLs), and deletes its copy of a cloud drive's or server's sync folder.
Local history stays. The synced files are left as they are; delete them (the folder, `Apps/YARC`,
or YARC's data in Google Drive's *Manage apps*) to remove the synced history everywhere it isn't
already merged.
