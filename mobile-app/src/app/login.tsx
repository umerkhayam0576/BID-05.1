import { useState } from 'react'
import { Text, View } from 'react-native'
import { ApiError } from '../core/api'
import { pinningViolation } from '../platform/pinning'
import { useAuth } from '../state/auth'
import { useLock } from '../state/lock'
import { colors, space } from '../theme'
import { Body, Button, Field, Notice, Screen } from '../ui'

export default function Login() {
  const { signIn, endedMessage } = useAuth()
  const lock = useLock()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    setBusy(true); setError(null)
    try {
      await signIn(email, password)
      lock.markUnlocked() // the password was just typed
    } catch (e) {
      setError(pinningViolation() ? 'The secure connection to the server could not be verified, so the app stopped. Do not use public Wi-Fi; try again on your mobile data or contact your administrator.' : e instanceof ApiError ? e.message : 'Could not sign in. Please try again.')
    } finally { setBusy(false); setPassword('') }
  }

  return (
    <Screen>
      <View style={{ paddingTop: space.xl * 2, gap: space.sm }}>
        <Text style={{ color: colors.accent, fontSize: 32, fontWeight: '800' }}>BidExact</Text>
        <Body muted>Sign in with the email and password you use on the web.</Body>
      </View>
      {endedMessage ? <Notice kind="warn">{endedMessage}</Notice> : null}
      {error ? <Notice>{error}</Notice> : null}
      <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="email" textContentType="username" />
      <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoComplete="current-password" textContentType="password" onSubmitEditing={submit} />
      <Button title="Sign in" onPress={submit} busy={busy} disabled={!email || !password} />
      <Body small muted>Forgot your password? Reset it on the BidExact website, then sign in here again.</Body>
    </Screen>
  )
}
