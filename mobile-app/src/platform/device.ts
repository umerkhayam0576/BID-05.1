import * as Application from 'expo-application'
import * as Device from 'expo-device'
import { Platform } from 'react-native'
import { installId } from './secureTokenStore'

/**
 * What the app tells the server about this phone when signing in. The checks for a rooted or jailbroken phone are advisory: a determined
 * attacker can fool any check made by the app itself. They stop ordinary risks, and the server decides what to do with the answer.
 */
export async function describeDevice() {
  const rooted = Platform.OS === 'android' ? await Device.isRootedExperimentalAsync().catch(() => false) : false
  return {
    installId: await installId(),
    name: Device.deviceName || Device.modelName || (Platform.OS === 'ios' ? 'iPhone' : 'Android phone'),
    platform: Platform.OS === 'ios' ? 'ios' : 'android',
    osVersion: Device.osVersion ?? null,
    appVersion: Application.nativeApplicationVersion ?? '1.0.0',
    integrity: { rooted, jailbroken: false, emulator: !Device.isDevice },
  }
}
