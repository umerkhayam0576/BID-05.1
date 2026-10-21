import Constants from 'expo-constants'
import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'
import type { Api } from '../core/api'

// What happens when a notice arrives while the app is open: show it, but do not play a sound or change the badge for something already on screen.
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
})

/**
 * Asks permission for notifications and tells the server where to send them for this phone. Lock-screen text is generic by default (the server
 * decides), so nothing private appears on a locked phone. Returns false if the person said no or the phone cannot receive them.
 */
export async function registerForPush(api: Api): Promise<boolean> {
  try {
    if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync('default', { name: 'Notifications', importance: Notifications.AndroidImportance.HIGH })
    let status = (await Notifications.getPermissionsAsync()).status
    if (status !== 'granted') status = (await Notifications.requestPermissionsAsync()).status
    if (status !== 'granted') return false
    const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId
    if (!projectId) return false
    const token = await Notifications.getExpoPushTokenAsync({ projectId })
    await api.put('/api/mobile/devices/current/push-token', { token: token.data, provider: 'expo' })
    return true
  } catch {
    return false
  }
}

export async function forgetPush(api: Api) {
  try { await api.put('/api/mobile/devices/current/push-token', { token: '' }) } catch { /* the server drops it when the sign-in ends */ }
}

export { Notifications }
