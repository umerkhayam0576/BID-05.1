import { and, inArray, isNull, isNotNull, eq } from 'drizzle-orm'
import { db } from '../db'
import { mobileDevices } from '../db/app-schema'

/**
 * Push notifications to the phone app, through Expo's push service (which delivers to Apple and Google).
 *
 * Privacy first: what shows on a locked screen is just "You have a new notification". The real text is in the app, behind the person's
 * fingerprint, face or passcode. A company can choose to show the headline on the lock screen with MOBILE_PUSH_SHOW_DETAILS=true.
 * The in-app notification is always saved first; a push that fails never loses anything.
 */
const pushUrl = () => (process.env.NODE_ENV !== 'production' && process.env.EXPO_PUSH_URL) || 'https://exp.host/--/api/v2/push/send'

export async function pushToUsers(userIds: string[], notification: { title: string; type: string; entityType?: string | null; entityId?: string | null; notificationId?: string }) {
  const wanted = [...new Set(userIds)]
  if (!wanted.length) return
  try {
    const devices = await db.select({ id: mobileDevices.id, token: mobileDevices.pushToken }).from(mobileDevices)
      .where(and(inArray(mobileDevices.userId, wanted), isNull(mobileDevices.revokedAt), isNotNull(mobileDevices.pushToken), eq(mobileDevices.pushProvider, 'expo')))
    if (!devices.length) return
    const details = process.env.MOBILE_PUSH_SHOW_DETAILS === 'true'
    const messages = devices.map((d: { token: string }) => ({
      to: d.token, sound: 'default', priority: 'high', channelId: 'default',
      title: 'Refay Management', body: details ? notification.title.slice(0, 120) : 'You have a new notification',
      // No business detail in the data either; the app fetches the notification itself once unlocked.
      data: { type: notification.type, entityType: notification.entityType ?? null },
    }))
    const response = await fetch(pushUrl(), { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(messages), signal: AbortSignal.timeout(5000) })
    const payload = await response.json().catch(() => ({})) as { data?: Array<{ status: string; details?: { error?: string } }> }
    // A phone that no longer has the app: forget its address so nothing more is sent to it.
    const dead = (payload.data ?? []).flatMap((t, i) => (t.status === 'error' && t.details?.error === 'DeviceNotRegistered' ? [devices[i].id as string] : []))
    if (dead.length) await db.update(mobileDevices).set({ pushToken: null, pushProvider: null, updatedAt: new Date() }).where(inArray(mobileDevices.id, dead))
  } catch (error) {
    console.error('[push] could not send', error instanceof Error ? error.message : error)
  }
}
