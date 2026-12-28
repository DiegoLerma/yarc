import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { Cipher } from './session-cookies.ts'

const ALGORITHM = 'aes-256-gcm'
const KEY_BYTES = 32
const NONCE_BYTES = 12
const TAG_BYTES = 16

/** Electron's safeStorage, which only answers asynchronously. */
export interface SystemEncryption {
  encrypt(text: string): Promise<Buffer>
  decrypt(data: Buffer): Promise<string>
}

/** A quit can't wait for the system, so the system encrypts a key beforehand, and that key encrypts the cookies. */
export async function createCookieCipher(system: SystemEncryption): Promise<Cipher> {
  const key = randomBytes(KEY_BYTES)
  const encryptedKey = (await system.encrypt(key.toString('base64'))).toString('base64')
  return {
    encrypt(text) {
      const nonce = randomBytes(NONCE_BYTES)
      const cipher = createCipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES })
      const encrypted = [cipher.update(text, 'utf8'), cipher.final()]
      return { key: encryptedKey, data: Buffer.concat([nonce, ...encrypted, cipher.getAuthTag()]).toString('base64') }
    },
    async decrypt(saved) {
      // Until December 2026 the system encrypted the cookies themselves.
      if (typeof saved === 'string') return system.decrypt(Buffer.from(saved, 'base64'))
      const savedKey = Buffer.from(await system.decrypt(Buffer.from(saved.key, 'base64')), 'base64')
      const data = Buffer.from(saved.data, 'base64')
      const decipher = createDecipheriv(ALGORITHM, savedKey, data.subarray(0, NONCE_BYTES), { authTagLength: TAG_BYTES })
      decipher.setAuthTag(data.subarray(-TAG_BYTES))
      return Buffer.concat([decipher.update(data.subarray(NONCE_BYTES, -TAG_BYTES)), decipher.final()]).toString('utf8')
    }
  }
}

/** Saves nothing, rather than saving cookies unencrypted. */
export function unavailableCipher(reason: unknown): Cipher {
  const refuse = () => {
    throw reason
  }
  return { encrypt: refuse, decrypt: refuse }
}
