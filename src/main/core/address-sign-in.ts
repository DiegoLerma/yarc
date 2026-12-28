import { unescape } from 'node:querystring'

export interface SignIn {
  site: string
  name: string
  password: string
}

export function readSignIn(address: string): SignIn {
  const { origin, username, password } = new URL(address)
  return { site: origin, name: unescape(username), password: unescape(password) }
}
