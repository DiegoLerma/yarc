import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, test } from 'node:test'
import { DropboxStore } from '../../src/main/sync/dropbox.ts'
import { GoogleDriveStore } from '../../src/main/sync/google-drive.ts'
import { OAuthSession, type OAuthApp } from '../../src/main/sync/oauth.ts'
import { OneDriveStore } from '../../src/main/sync/onedrive.ts'

const PROVIDER: OAuthApp = { authorizeUrl: 'https://provider.test/authorize', tokenUrl: 'https://provider.test/token', clientId: 'yarc', scope: 'files' }

type Drive = (url: URL, request: RequestInit) => Response

/** A signed-in session whose requests the given drive answers. */
function signedInTo(drive: Drive): OAuthSession {
  const network: typeof fetch = async (url, init) => (String(url) === PROVIDER.tokenUrl ? Response.json({ access_token: 'access', expires_in: 3600 }) : drive(new URL(String(url)), init ?? {}))
  return new OAuthSession(PROVIDER, 'lasting', () => {}, network)
}

const sent = (request: RequestInit) => Buffer.from(request.body as Uint8Array)
const header = (request: RequestInit, name: string) => (request.headers as Record<string, string>)[name]
const NOTES = Buffer.from('notes from this computer')

describe('syncing through Dropbox', () => {
  function dropbox(pageSize = 100) {
    const files = new Map<string, Buffer>()
    const missing = () => Response.json({ error_summary: 'path/not_found/' }, { status: 409 })
    const page = (from: number) => {
      const paths = [...files.keys()].slice(from, from + pageSize)
      const entries = paths.map((path) => ({ '.tag': 'file', path_display: path, content_hash: `version of ${path}` }))
      return Response.json({ entries, cursor: String(from + pageSize), has_more: from + pageSize < files.size })
    }
    const answer: Drive = (url, request) => {
      const asked = JSON.parse(header(request, 'Dropbox-API-Arg') ?? String(request.body))
      if (url.pathname === '/2/files/upload') return files.set(asked.path, sent(request)) && Response.json({})
      if (url.pathname === '/2/files/download') return files.has(asked.path) ? new Response(new Uint8Array(files.get(asked.path)!)) : missing()
      if (url.pathname === '/2/files/delete_v2') return files.delete(asked.path) ? Response.json({}) : missing()
      if (url.pathname === '/2/files/list_folder') return files.size ? page(0) : missing()
      return page(Number(asked.cursor))
    }
    return new DropboxStore(signedInTo(answer))
  }

  test('a file put there is listed with its version and read back the same', async () => {
    const store = dropbox()
    await store.write('history/notes.bin', NOTES)
    assert.deepEqual([...(await store.list())], [['history/notes.bin', 'version of /history/notes.bin']])
    assert.deepEqual(await store.read('history/notes.bin'), NOTES)
  })

  test('a folder Dropbox hasn’t made yet lists as empty', async () => {
    assert.equal((await dropbox().list()).size, 0)
  })

  test('a long list is read to its end, page by page', async () => {
    const store = dropbox(2)
    for (const name of ['one', 'two', 'three', 'four', 'five']) await store.write(name, NOTES)
    assert.deepEqual([...(await store.list()).keys()], ['one', 'two', 'three', 'four', 'five'])
  })

  test('removing a file that is already gone is fine', async () => {
    await dropbox().remove('history/notes.bin')
  })

  test('a failure says what was being done and what Dropbox answered', async () => {
    await assert.rejects(dropbox().read('history/notes.bin'), /Dropbox couldn’t download history\/notes\.bin: path\/not_found/)
  })
})

describe('syncing through OneDrive', () => {
  function oneDrive() {
    const files = new Map<string, Buffer>()
    const childrenOf = (folder: string) => {
      const inside = [...files.keys()].filter((path) => path.startsWith(folder)).map((path) => path.slice(folder.length))
      const names = [...new Set(inside.map((rest) => rest.split('/')[0]))]
      return names.map((name) => (inside.includes(name) ? { name, cTag: `version of ${folder}${name}` } : { name, folder: {} }))
    }
    const answer: Drive = (url, request) => {
      const [, path = '', what = ''] = /approot(?::\/(.*):)?(\/children|\/content)?$/.exec(decodeURIComponent(url.pathname)) ?? []
      if (what === '/children') return files.size ? Response.json({ value: childrenOf(path && `${path}/`) }) : new Response('', { status: 404 })
      if (request.method === 'PUT') return files.set(path, sent(request)) && Response.json({})
      if (request.method === 'DELETE') return new Response(null, { status: files.delete(path) ? 204 : 404 })
      return files.has(path) ? new Response(new Uint8Array(files.get(path)!)) : Response.json({ error: { message: 'The file is not there' } }, { status: 404 })
    }
    return new OneDriveStore(signedInTo(answer))
  }

  test('files, also those in folders, are listed with their version and read back the same', async () => {
    const store = oneDrive()
    await store.write('header.json', NOTES)
    await store.write('history/2026/notes.bin', NOTES)
    assert.deepEqual([...(await store.list())].sort(), [
      ['header.json', 'version of header.json'],
      ['history/2026/notes.bin', 'version of history/2026/notes.bin']
    ])
    assert.deepEqual(await store.read('history/2026/notes.bin'), NOTES)
  })

  test('a folder OneDrive hasn’t made yet lists as empty', async () => {
    assert.equal((await oneDrive().list()).size, 0)
  })

  test('removing a file that is already gone is fine', async () => {
    await oneDrive().remove('header.json')
  })

  test('a failure says what was being done and what OneDrive answered', async () => {
    await assert.rejects(oneDrive().read('header.json'), /OneDrive couldn’t download header\.json: The file is not there/)
  })
})

describe('syncing through Google Drive', () => {
  /** Newest first, as Google Drive lists them. */
  function googleDrive(files: { id: string; name: string; data: Buffer }[] = []) {
    const uploaded = (request: RequestInit) => {
      const body = sent(request)
      const text = body.toString('latin1')
      const name: string = JSON.parse(text.slice(text.indexOf('{'), text.indexOf('}') + 1)).name
      const start = text.indexOf('\r\n\r\n', text.indexOf('application/octet-stream')) + 4
      return { id: `file-${files.length + 1}`, name, data: body.subarray(start, text.lastIndexOf('\r\n--')) }
    }
    const answer: Drive = (url, request) => {
      const askedFor = /\/files\/([^/]+)$/.exec(url.pathname)?.[1]
      const file = files.find((candidate) => candidate.id === askedFor)
      if (!askedFor && request.method === 'POST') {
        files.unshift(uploaded(request))
        return Response.json({ id: files[0].id })
      }
      if (!askedFor) return Response.json({ files: files.map(({ id, name, data }) => ({ id, name, md5Checksum: createHash('md5').update(data).digest('hex') })) })
      if (!file) return Response.json({ error: { message: 'File not found' } }, { status: 404 })
      if (request.method === 'PATCH') file.data = sent(request)
      if (request.method === 'DELETE') files.splice(files.indexOf(file), 1)
      return new Response(new Uint8Array(file.data))
    }
    return { store: new GoogleDriveStore(signedInTo(answer)), files }
  }
  const version = (data: Buffer) => createHash('md5').update(data).digest('hex')
  const CHANGED = Buffer.from('notes, changed')

  test('a new file is made once, and writing it again replaces what it holds', async () => {
    const { store, files } = googleDrive()
    await store.write('notes.bin', NOTES)
    await store.write('notes.bin', CHANGED)
    assert.equal(files.length, 1)
    assert.deepEqual([...(await store.list())], [['notes.bin', version(CHANGED)]])
    assert.deepEqual(await store.read('notes.bin'), CHANGED)
  })

  test('when two computers made the same file at once, the newest one counts', async () => {
    const { store } = googleDrive([
      { id: 'newest', name: 'notes.bin', data: CHANGED },
      { id: 'oldest', name: 'notes.bin', data: NOTES }
    ])
    assert.deepEqual([...(await store.list())], [['notes.bin', version(CHANGED)]])
    assert.deepEqual(await store.read('notes.bin'), CHANGED)
  })

  test('a file another computer removed is made again by the next write', async () => {
    const { store, files } = googleDrive()
    await store.write('notes.bin', NOTES)
    files.length = 0
    await store.write('notes.bin', CHANGED)
    assert.deepEqual(await store.read('notes.bin'), CHANGED)
  })

  test('a file that is gone from the drive says so when it is read', async () => {
    await assert.rejects(googleDrive().store.read('notes.bin'), /notes\.bin is no longer in Google Drive/)
  })
})
