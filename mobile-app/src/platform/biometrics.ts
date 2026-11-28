import * as LocalAuthentication from 'expo-local-authentication'

export type UnlockResult = 'ok' | 'cancelled' | 'unavailable' | 'failed'

/** Whether this phone can check fingerprint, face or a screen-lock passcode at all. */
export async function canUnlockWithDevice(): Promise<boolean> {
  try {
    const level = await LocalAuthentication.getEnrolledLevelAsync()
    return level !== LocalAuthentication.SecurityLevel.NONE
  } catch {
    return false
  }
}

/**
 * Asks the person to prove it is them with fingerprint or face, falling back to the phone's own passcode. The app never sees the fingerprint or
 * the passcode: the phone answers only yes or no.
 */
export async function unlockWithDevice(message = 'Unlock Refay Management'): Promise<UnlockResult> {
  if (!(await canUnlockWithDevice())) return 'unavailable'
  try {
    const result = await LocalAuthentication.authenticateAsync({ promptMessage: message, cancelLabel: 'Cancel', disableDeviceFallback: false })
    if (result.success) return 'ok'
    return result.error === 'user_cancel' || result.error === 'system_cancel' || result.error === 'app_cancel' ? 'cancelled' : result.error === 'not_available' || result.error === 'not_enrolled' || result.error === 'passcode_not_set' ? 'unavailable' : 'failed'
  } catch {
    return 'failed'
  }
}
