import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { useAuth } from '../state/auth'
import { useLock } from '../state/lock'
import { colors, space } from '../theme'
import { Body, Button, Heading } from '../ui'

/** Covers everything until the person proves who they are with fingerprint, face or the phone's passcode. */
export function LockScreen() {
  const lock = useLock()
  const { signOut } = useAuth()
  const [message, setMessage] = useState<string | null>(null)

  const attempt = async () => {
    const result = await lock.unlock()
    setMessage(result === 'failed' ? 'That did not work. Try again.' : result === 'cancelled' ? null : null)
  }
  // Ask straight away when the app opens or comes back; the button is there if the person cancelled.
  useEffect(() => { void attempt() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <View accessibilityViewIsModal style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.md }}>
      <Text style={{ color: colors.accent, fontSize: 40 }}>🔒</Text>
      <Heading>Refay Management is locked</Heading>
      <Body muted>Unlock with your fingerprint, face or phone passcode.</Body>
      {message ? <Body>{message}</Body> : null}
      <View style={{ width: '100%', gap: space.sm, marginTop: space.md }}>
        <Button title="Unlock" onPress={attempt} />
        <Button title="Sign out" kind="secondary" onPress={() => void signOut()} />
      </View>
    </View>
  )
}

/** Shown whenever the app is not in front, so the phone's app switcher never shows company data. */
export function PrivacyCover() {
  return (
    <View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: colors.accent, fontSize: 22, fontWeight: '700' }}>Refay Management</Text>
    </View>
  )
}
