import type { StoredSession, TokenStore } from '../core/session'

// Browser preview only (the phone app runs in a web page for demos). A browser has no Keychain/Keystore, so this keeps the session in
// localStorage, which is NOT protected like the phone's secure storage. Phones never use this file.
const KEY = 'bidexact.session.v1'
const read = (key: string) => { try { return window.localStorage.getItem(key) } catch { return null } }
const write = (key: string, value: string | null) => { try { if (value === null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, value) } catch { /* private window */ } }

export const secureTokenStore: TokenStore = {
  async load() { const raw = read(KEY); try { return raw ? (JSON.parse(raw) as StoredSession) : null } catch { return null } },
  async save(session) { write(KEY, JSON.stringify(session)) },
  async clear() { write(KEY, null) },
}

export async function installId(): Promise<string> {
  const key = 'bidexact.install.v1'
  const existing = read(key)
  if (existing) return existing
  const id = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('')
  write(key, id)
  return id
}

export async function getPref(name: string): Promise<string | null> { return read(`bidexact.pref.${name}`) }
export async function setPref(name: string, value: string | null) { write(`bidexact.pref.${name}`, value) }
