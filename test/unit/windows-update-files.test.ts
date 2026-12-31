import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { describeSignedInstallers, hasCertificateTable, withInstaller } from '../../scripts/windows-update-files.mts'

const LATEST_YML = `version: 1.2.3
files:
  - url: YARC-Setup-1.2.3-x64.exe
    sha512: unsignedX64==
    size: 100
  - url: YARC-Setup-1.2.3-arm64.exe
    sha512: unsignedArm64==
    size: 100
path: YARC-Setup-1.2.3-x64.exe
sha512: unsignedX64==
releaseDate: '2026-12-30T11:55:00.615Z'
`

function installer(certificateTableSize: number): Buffer {
  const file = Buffer.alloc(40_000, 7)
  const peHeader = 0x80
  const optionalHeader = peHeader + 24
  file.writeUInt32LE(peHeader, 0x3c)
  file.writeUInt16LE(0x10b, optionalHeader)
  file.writeUInt32LE(certificateTableSize, optionalHeader + 96 + 4 * 8 + 4)
  return file
}

function releaseFolder(x64: Buffer, arm64: Buffer): string {
  const folder = mkdtempSync(path.join(tmpdir(), 'yarc-windows-update-files-'))
  writeFileSync(path.join(folder, 'latest.yml'), LATEST_YML)
  writeFileSync(path.join(folder, 'YARC-Setup-1.2.3-x64.exe'), x64)
  writeFileSync(path.join(folder, 'YARC-Setup-1.2.3-arm64.exe'), arm64)
  return folder
}

describe('After Windows signs the installers, the update files describe the signed ones', () => {
  test('an installer is signed when its certificate table holds something', () => {
    assert.equal(hasCertificateTable(installer(0)), false)
    assert.equal(hasCertificateTable(installer(9000)), true)
  })

  test("latest.yml gets one installer's new hash and size, and the other's stay", () => {
    assert.equal(
      withInstaller(LATEST_YML, 'YARC-Setup-1.2.3-arm64.exe', { sha512: 'signedArm64==', size: 250 }),
      LATEST_YML.replace('unsignedArm64==\n    size: 100', 'signedArm64==\n    size: 250')
    )
  })

  test('the installer that "path" names also gets its new hash at the end of latest.yml', () => {
    const latestYml = withInstaller(LATEST_YML, 'YARC-Setup-1.2.3-x64.exe', { sha512: 'signedX64==', size: 250 })
    assert.match(latestYml, /^sha512: signedX64==$/m)
    assert.doesNotMatch(latestYml, /unsignedX64/)
  })

  test("an installer latest.yml doesn't list stops the release", () => {
    assert.throws(() => withInstaller(LATEST_YML, 'YARC-Setup-9.9.9-x64.exe', { sha512: 'signed==', size: 250 }), /doesn't describe/)
  })

  test('an installer that came back unsigned stops the release', async () => {
    await assert.rejects(describeSignedInstallers(releaseFolder(installer(9000), installer(0))), /no Authenticode signature/)
  })

  test('every signed installer gets its hash in latest.yml and a blockmap of all its bytes', async () => {
    const signed = installer(9000)
    const folder = releaseFolder(signed, signed)
    await describeSignedInstallers(folder)
    const latestYml = readFileSync(path.join(folder, 'latest.yml'), 'utf8')
    const sha512 = createHash('sha512').update(signed).digest('base64')
    assert.equal(latestYml.split(`sha512: ${sha512}\n    size: ${signed.length}`).length, 3)
    for (const arch of ['x64', 'arm64']) {
      const blockmap = JSON.parse(gunzipSync(readFileSync(path.join(folder, `YARC-Setup-1.2.3-${arch}.exe.blockmap`))).toString())
      assert.equal(blockmap.files[0].sizes.reduce((total: number, size: number) => total + size, 0), signed.length)
    }
  })
})
