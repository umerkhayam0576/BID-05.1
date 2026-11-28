/**
 * Where the Refay Management server is. Set EXPO_PUBLIC_API_URL when building (see README). A release build refuses to talk to anything that is not
 * https, so a mistake in the setting can never send sign-ins over an unprotected connection.
 */
const raw = (process.env.EXPO_PUBLIC_API_URL || '').trim().replace(/\/+$/, '')

export const API_URL: string = (() => {
  if (!raw) {
    if (__DEV__) return 'http://10.0.2.2:3000' // the Android emulator's address for the computer it runs on
    throw new Error('EXPO_PUBLIC_API_URL is not set for this build')
  }
  if (!__DEV__ && !raw.startsWith('https://')) throw new Error('A release build must use an https server address')
  return raw
})()

/** Must match the "scheme" in app.json. The server only sends people back to addresses that start with this. */
export const APP_SCHEME = 'bidexact'
export const CONNECT_REDIRECT = `${APP_SCHEME}://connected`
