import * as Crypto from 'expo-crypto'
import * as SecureStore from 'expo-secure-store'
import type { StoredSession, TokenStore } from '../core/session'

const KEY = 'bidexact.session.v1'
// Kept in the phone's protected storage (iOS Keychain, Android Keystore), readable only while the phone is unlocked, and never copied to a
// backup or to a new phone.
const OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }

export const secureTokenStore: TokenStore = {
  async load() {
    try {
      const raw = await SecureStore.getItemAsync(KEY, OPTIONS)
      return raw ? (JSON.parse(raw) as StoredSession) : null
    } catch {
      return null
    }
  },
  async save(session) { await SecureStore.setItemAsync(KEY, JSON.stringify(session), OPTIONS) },
  async clear() { try { await SecureStore.deleteItemAsync(KEY, OPTIONS) } catch { /* nothing stored */ } },
}

/** A random identity for this install, created once. The server uses it to recognise the same phone on its next sign-in. */
export async function installId(): Promise<string> {
  const key = 'bidexact.install.v1'
  try {
    const existing = await SecureStore.getItemAsync(key)
    if (existing) return existing
  } catch { /* create a new one */ }
  const bytes = Crypto.getRandomBytes(24)
  const id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  await SecureStore.setItemAsync(key, id, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY })
  return id
}

/** Small non-secret preferences (which company was last open). */
export async function getPref(name: string): Promise<string | null> {
  try { return await SecureStore.getItemAsync(`bidexact.pref.${name}`) } catch { return null }
}
export async function setPref(name: string, value: string | null) {
  try {
    if (value === null) await SecureStore.deleteItemAsync(`bidexact.pref.${name}`)
    else await SecureStore.setItemAsync(`bidexact.pref.${name}`, value)
  } catch { /* a forgotten preference is harmless */ }
}
