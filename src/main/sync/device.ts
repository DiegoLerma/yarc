import { readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import type { HistoryDevice } from '../../shared/ipc-types'
import { writeAtomic } from './engine.ts'

/** What a device says about itself in `devices/<device>`. */
export interface DeviceInfo {
  name: string
  platform: HistoryDevice['platform']
}

const PLATFORMS: HistoryDevice['platform'][] = ['mac', 'windows', 'linux']
const NAME_LENGTH = 40

export function cleanDeviceName(name: string): string {
  return name.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, NAME_LENGTH).trim()
}

/** The computer's network name without its domain: `Annas-MacBook.local` is `Annas-MacBook`. */
export function defaultDeviceName(host = hostname()): string {
  return cleanDeviceName(host.split('.')[0]) || 'Computer'
}

export function platformOf(platform: string = process.platform): DeviceInfo['platform'] {
  return ({ darwin: 'mac', win32: 'windows', linux: 'linux' } as const)[platform as 'darwin' | 'win32' | 'linux'] ?? 'unknown'
}

/** Another device's file is only trusted as far as its shape: undefined when it has no usable name. */
export function deviceInfo(value: unknown): DeviceInfo | undefined {
  const { name, platform } = (value ?? {}) as Record<string, unknown>
  const cleaned = typeof name === 'string' ? cleanDeviceName(name) : ''
  if (!cleaned) return undefined
  return { name: cleaned, platform: PLATFORMS.find((known) => known === platform) ?? 'unknown' }
}

function saved(dir: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, 'device.json'), 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/** The name the user gave this computer, or its network name. */
export function deviceName(dir: string): string {
  const { name } = saved(dir)
  return (typeof name === 'string' && cleanDeviceName(name)) || defaultDeviceName()
}

/** An empty name goes back to the network name. Returns the name now in use. */
export function saveDeviceName(dir: string, name: string): string {
  const cleaned = cleanDeviceName(name)
  writeAtomic(join(dir, 'device.json'), Buffer.from(JSON.stringify({ ...saved(dir), name: cleaned || undefined })))
  return cleaned || defaultDeviceName()
}
