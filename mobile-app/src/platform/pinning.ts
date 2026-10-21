import { addSslPinningErrorListener, initializeSslPinning, isSslPinningAvailable } from 'react-native-ssl-public-key-pinning'
import { API_URL } from '../config'
import { parsePins } from '../core/pins'

/**
 * Public-key pinning: the app only talks to a server whose certificate key matches the fingerprints built into the app, so even a fake
 * certificate from a hostile Wi-Fi network or a compromised certificate authority is refused. Needs at least two fingerprints (one current, one
 * backup) in EXPO_PUBLIC_API_PINS, as base64 SHA-256 public-key hashes. Works in development and store builds, not in Expo Go.
 */
export type PinningStatus = 'enabled' | 'not_configured' | 'unavailable' | 'failed'

let status: PinningStatus = 'not_configured'
let violated = false

export const pinningStatus = () => status
/** True once the phone has refused a connection because the server's key did not match. */
export const pinningViolation = () => violated


async function start(): Promise<void> {
  const pins = parsePins(process.env.EXPO_PUBLIC_API_PINS)
  if (pins.length === 0) { status = 'not_configured'; return }
  if (pins.length < 2) { status = 'failed'; throw new Error('Pinning needs at least two fingerprints (a current one and a backup)') }
  if (!isSslPinningAvailable()) { status = 'unavailable'; return }
  try {
    const host = new URL(API_URL).hostname
    await initializeSslPinning({ [host]: { includeSubdomains: false, publicKeyHashes: pins } })
    addSslPinningErrorListener(() => { violated = true })
    status = 'enabled'
  } catch (error) {
    status = 'failed'
    throw error
  }
}

/** Started as soon as the app loads; everything that talks to the server waits for it, so no request can slip out before pinning is on. */
export const pinningReady: Promise<void> = start().catch(() => undefined)
