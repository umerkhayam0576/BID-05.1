import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { usePreventScreenCapture } from 'expo-screen-capture'
import * as SplashScreen from 'expo-splash-screen'
import { useEffect } from 'react'
import { Platform, View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { LockScreen, PrivacyCover } from '../components/LockScreen'
import { AuthProvider, useAuth } from '../state/auth'
import { LivePulse } from '../state/live'
import { LockProvider, useLock } from '../state/lock'
import { WorkspaceProvider } from '../state/workspace'
import { colors } from '../theme'
import { Loading } from '../ui'

SplashScreen.preventAutoHideAsync().catch(() => undefined)

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <LockProvider>
          <WorkspaceProvider>
            <Shell />
          </WorkspaceProvider>
        </LockProvider>
      </AuthProvider>
    </SafeAreaProvider>
  )
}

function Shell() {
  const { status } = useAuth()
  const { locked, covered } = useLock()
  useEffect(() => { if (status !== 'loading') void SplashScreen.hideAsync().catch(() => undefined) }, [status])
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <StatusBar style="light" />
      {status === 'signedIn' ? <ProtectScreen /> : null}
      <LivePulse />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}>
        <Stack.Protected guard={status === 'signedOut'}>
          <Stack.Screen name="login" />
        </Stack.Protected>
        <Stack.Protected guard={status === 'signedIn'}>
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="security" />
          <Stack.Screen name="notification-settings" />
          <Stack.Screen name="connected-apps" />
          <Stack.Screen name="project/[id]" />
          <Stack.Screen name="project-new" />
          <Stack.Screen name="files" />
          <Stack.Screen name="my-money" />
          <Stack.Screen name="time" />
          <Stack.Screen name="people" />
          <Stack.Screen name="sales" />
          <Stack.Screen name="payroll" />
          <Stack.Screen name="lending" />
          <Stack.Screen name="company" />
          <Stack.Screen name="legal" />
          <Stack.Screen name="hr-records" />
          <Stack.Screen name="offboarding" />
          <Stack.Screen name="contractors" />
          <Stack.Screen name="bids" />
          <Stack.Screen name="admin" />
          <Stack.Screen name="clients" />
          <Stack.Screen name="team" />
          <Stack.Screen name="leave" />
          <Stack.Screen name="expenses" />
          <Stack.Screen name="reminders" />
          <Stack.Screen name="reports" />
          <Stack.Screen name="statements" />
          <Stack.Screen name="plan-billing" />
          <Stack.Screen name="support-requests" />
          <Stack.Screen name="your-data" />
          <Stack.Screen name="personal-statements" />
          <Stack.Screen name="invoices" />
          <Stack.Screen name="ledger" />
          <Stack.Screen name="companies" />
          <Stack.Screen name="personal-finance" />
          <Stack.Screen name="time-review" />
          <Stack.Screen name="bank-links" />
          <Stack.Screen name="chat/index" />
          <Stack.Screen name="chat/[id]" />
        </Stack.Protected>
      </Stack>
      {status === 'loading' ? <Loading /> : null}
      {status === 'signedIn' && locked ? <LockScreen /> : null}
      {covered ? <PrivacyCover /> : null}
    </View>
  )
}

/** While signed in, the phone will not let the screen be captured or recorded (screenshots show a blank on Android, and are blocked on iOS). */
function ProtectScreen() {
  // Platform.OS never changes while the app runs, so the hook is always called or never called. The browser preview has no screen capture to block.
  if (Platform.OS !== 'web') usePreventScreenCapture('bidexact')
  return null
}
